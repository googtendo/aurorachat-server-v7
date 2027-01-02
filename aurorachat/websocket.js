const ws = require('ws')
const v7 = require('./v7')
const antivpn = require('./antivpn')

/**
 * @param {import('./core')} core
 * @param {Number} port
 */
const WSServer = function(core, port) {
    const server = new ws.WebSocketServer({
        port
    }, () => console.log('WS server on port', port))

    server.on('connection', (socket, req) => {
        const rawip = req.socket.remoteAddress
        const ip = core.computeIP(rawip)
        if(core.checkIPBan(ip)) {
            socket.send('ipbanned|\n')
            socket.close()
            console.warn(`Attempted IP-Ban connection from ${ip} (${rawip})`)
            return
        }

        console.log(`Connection from ${ip} (${rawip})`)

        const client = core.connect(ip, msg => {
            socket.send(`msg|${v7.encodeV7(msg.author)}|${v7.encodeV7(msg.content)}|${msg.timestamp}|${v7.encodeV7(msg.platform || '')}|\n`)
        }, () => {
            socket.close()
        })

        antivpn(ip).then( isbad => {
            if(!isbad) return
            client.disconnect()
            socket.close()
            core.banIP(ip)
        } )

        socket.on('close', code => {
            client.disconnect()
            console.log(`Goodbye ${ip} (${rawip})`)
        })

        socket.on('message', data => {
            try {
                const msgs = data.toString('utf-8').trim().split('\n')
                for(const msg of msgs) {
                    const [command, ...args] = msg.split('|').map(v => decodeURIComponent(v).trim())
                    switch(command) {
                        case 'platform': {
                            client.setPlatform(args[0])
                        } break

                        case 'history': {
                            const [rawsize] = args
                            let size = 0
                            if(rawsize)
                                size = parseInt(rawsize)
                            if(size == NaN) size = 0
                            if(size < 0) size = 0

                            let msgs = client.getRoomHistory().map(msg => `msg|${v7.encodeV7(msg.author)}|${v7.encodeV7(msg.content)}|${msg.timestamp}|${v7.encodeV7(msg.platform || '')}|\n`).join('')
                            if(size) msgs = msgs.slice(-size)

                            socket.send(msgs)
                        } break

                        case 'profile': {
                            if(!client.user) {
                                socket.send(`err|nologin|\n`)
                                break
                            }

                            const [action, ...profileArgs] = args

                            switch(action) {
                                case 'setbio': {
                                    const bio = profileArgs[0] || ''

                                    if(Array.from(bio).length > 100) {
                                        socket.send(`err|bio_too_long|\n`)
                                        break
                                    }

                                    client.user.bio = bio
                                    socket.send(`ok|\n`)
                                } break

                                case 'getbio': {
                                    const user = core.getUserByLogin(profileArgs[0])

                                    if(!user) {
                                        socket.send(`err|user_not_found|\n`)
                                        break
                                    }

                                    socket.send(`profile|${encodeURIComponent(user.login)}|${encodeURIComponent(user.bio || '')}|\n`)
                                } break
                            }
                        } break

                        default: {
                            const response = v7(client, command, args)
                            if(response)
                                socket.send(response.map(v => v7.encodeV7(v)).join('|') + '|\n')
                        }
                    }
                }
            } catch(e) {
                console.error(e)
                socket.send(`err|unknown_internal|\n`) // How did we get here?
            }
        })

        socket.send(`hello|v7|${v7.encodeV7(core.servername)}|\n`)
    })
}

module.exports = WSServer
