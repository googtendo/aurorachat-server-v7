const net = require('net')
const v7 = require('./v7')
const antivpn = require('./antivpn')

/**
 * @param {import('./core')} core
 * @param {Number} port
 */
const TCPServer = function(core, port) {
    const server = net.createServer(socket => {
        const rawip = socket.remoteAddress
        const ip = core.computeIP(rawip)
        if(core.checkIPBan(ip)) {
            socket.write(`ipbanned|\n`)
            socket.destroy()
            console.warn(`Attempted IP-Ban connection from ${ip} (${rawip})`)
            return
        }

        console.log(`Connection from ${ip} (${rawip})`)

        const client = core.connect(ip, msg => {
            socket.write(`msg|${v7.encodeV7(msg.author)}|${v7.encodeV7(msg.content)}|${msg.timestamp}|${v7.encodeV7(msg.platform || '')}|\n`)
        }, () => {
            socket.destroy()
        })

        antivpn(ip).then( isbad => {
            if(!isbad) return
                client.disconnect()
                socket.destroy()
                core.banIP(ip)
        } )

        socket.on('close', err => {
            client.disconnect()
            console.log(`Goodbye ${ip} (${rawip})`)
        })

        socket.on('data', data => {
            try {
                const msgs = data.toString('utf-8').trim().split('\n')
                for(const msg of msgs) {
                    const [command, ...args] = msg.split('|').map(v => decodeURIComponent(v).trim())
                    switch(command) {
                        case 'platform': {
                            if(client.setPlatform(args[0]))
                                socket.write(`ok|\n`)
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

                                            socket.write(msgs)
                        } break

                        case 'profile': {
                            if(!client.user) {
                                socket.write(`err|nologin|\n`)
                                break
                            }
                            const [action, ...profileArgs] = args
                            switch (action) {
                                case 'setbio': {
                                    const bio = profileArgs[0] || ''
                                    if(Array.from(bio).length > 100) {
                                        socket.write(`err|bio_too_long|\n`)
                                        break
                                    }
                                    client.user.bio = bio
                                    socket.write(`ok|\n`)
                                } break
                                case 'getbio': {
                                    const user = core.getUserByLogin(profileArgs[0])

                                    if(!user) {
                                        socket.write(`err|user_not_found|\n`)
                                        break
                                    }

                                    socket.write(`profile|${encodeURIComponent(user.login)}|${encodeURIComponent(user.bio || '')}|\n`)
                                } break
                            }
                        } break

                        default: {
                            const response = v7(client, command, args)
                            if(response)
                                socket.write(response.map(v => v7.encodeV7(v)).join('|') + '|\n')
                        }
                    }
                }
            } catch(e) {
                console.error(e)
                socket.write(`err|unknown_internal|\n`) // How did we get here?
            }
        })

        socket.on('error', e => {
            console.error(e, `Error on ${ip} (${rawip})`)
            client.disconnect()
            socket.destroy()
        })

        socket.write(`hello|v7|${v7.encodeV7(core.servername)}|\n`)
    } )
    server.listen(port, () => console.log('TCP server on port', port))
}

module.exports = TCPServer
