const ws = require('ws')
const crypto = require('crypto')
const v7 = require('./v7')
const antivpn = require('./antivpn')
const voice = require('./voice')

const voiceReady = voice.init()

/**
 * @param {import('./core')} core
 * @param {Number} port
 */
const WSServer = function(core, port) {
    const server = new ws.WebSocketServer({
        port,
        maxPayload: 5 * 1024 * 1024
    }, () => console.log('WS server on port', port))

    // Live voice participants are tracked separately from text-room membership.
    const voiceParticipants = new Map()

    function send(socket, message) {
        if(socket.readyState === ws.OPEN) socket.send(message)
    }

    function roomParticipants(room) {
        return [...voiceParticipants.values()]
            .filter(p => p.room === room && p.socket.readyState === ws.OPEN)
    }

    function leaveVoice(participant) {
        if(!participant) return
        voiceParticipants.delete(participant.id)

        for(const other of roomParticipants(participant.room)) {
            send(other.socket, `voicechat|peer_leave|${participant.id}|\n`)
        }
    }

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
            if(socket.readyState !== ws.OPEN) return

            socket.send(
                `msg|${v7.encodeV7(msg.author)}|${v7.encodeV7(msg.content)}|${msg.timestamp}|\n`
            )
        }, () => {
            if(socket.readyState === ws.OPEN) socket.close()
        })

        let uploadingVoice = false
        let voiceParticipant = null

        antivpn(ip).then(isbad => {
            if(!isbad) return

            leaveVoice(voiceParticipant)
            voiceParticipant = null
            client.disconnect()

            if(socket.readyState === ws.OPEN) socket.close()

            core.banIP(ip)
        }).catch(error => {
            console.error('Anti-VPN check failed:', error)
        })

        socket.on('close', () => {
            leaveVoice(voiceParticipant)
            voiceParticipant = null
            client.disconnect()
            console.log(`Goodbye ${ip} (${rawip})`)
        })

        socket.on('message', async (data, isBinary) => {
            try {
                if(isBinary) {
                    if(!uploadingVoice) return

                    uploadingVoice = false

                    await voiceReady

                    const metadata = await voice.save(client, data)

                    core.send({
                        author: client.user.login,
                        room: client.room,
                        content: `voice:${metadata.id}`,
                        timestamp: metadata.timestamp
                    })

                    send(socket, `voice|uploaded|${metadata.id}|\n`)
                    return
                }

                const msgs = data.toString('utf-8').trim().split('\n')

                for(const msg of msgs) {
                    if(!msg) continue

                    const [command, ...args] = msg.split('|')
                        .map(v => decodeURIComponent(v).trim())

                    switch(command) {
                        case 'voicechat': {
                            if(!client.user || !client.room) {
                                throw new Error('unauthorized')
                            }

                            const action = args[0]

                            if(action === 'join') {
                                if(voiceParticipant) leaveVoice(voiceParticipant)

                                const participant = {
                                    id: crypto.randomUUID(),
                                    name: client.user.login,
                                    room: client.room,
                                    socket,
                                    client
                                }

                                voiceParticipant = participant
                                voiceParticipants.set(participant.id, participant)

                                const existing = roomParticipants(client.room)
                                    .filter(p => p.id !== participant.id)
                                    .map(p => ({ id: p.id, name: p.name }))

                                send(socket,
                                    `voicechat|joined|${participant.id}|${Buffer.from(JSON.stringify(existing)).toString('base64url')}|\n`
                                )

                                for(const other of existing) {
                                    const peer = voiceParticipants.get(other.id)
                                    if(peer) send(peer.socket,
                                        `voicechat|peer_join|${participant.id}|${v7.encodeV7(participant.name)}|\n`
                                    )
                                }
                                continue
                            }

                            if(action === 'leave') {
                                leaveVoice(voiceParticipant)
                                voiceParticipant = null
                                send(socket, 'voicechat|left|\n')
                                continue
                            }

                            if(action === 'signal') {
                                if(!voiceParticipant) throw new Error('voice_not_joined')

                                const [targetId, kind, payload] = args.slice(1)
                                if(!targetId || !['offer', 'answer', 'ice', 'mute', 'unmute'].includes(kind)) {
                                    throw new Error('invalid_signal')
                                }

                                if(!payload || payload.length > 64000) {
                                    throw new Error('invalid_signal')
                                }

                                const target = voiceParticipants.get(targetId)
                                if(!target || target.room !== voiceParticipant.room) {
                                    continue
                                }

                                send(target.socket,
                                    `voicechat|signal|${voiceParticipant.id}|${v7.encodeV7(voiceParticipant.name)}|${kind}|${payload}|\n`
                                )
                                continue
                            }

                            throw new Error('invalid_voicechat_command')
                        }

                        case 'voice': {
                            if(args[0] === 'upload') {
                                if(!client.user || !client.room) {
                                    throw new Error('unauthorized')
                                }

                                if(uploadingVoice) {
                                    throw new Error('upload_in_progress')
                                }

                                uploadingVoice = true
                            }

                            if(args[0] === 'download') {
                                if(!client.user || !client.room) {
                                    throw new Error('unauthorized')
                                }

                                await voiceReady

                                const result = await voice.get(client, args[1])

                                if(socket.readyState !== ws.OPEN) return

                                socket.send(
                                    `voice|file|${result.metadata.id}|${v7.encodeV7(result.metadata.author)}|${result.metadata.timestamp}|\n`
                                )

                                socket.send(result.audio, { binary: true })
                            }
                        } break

                        case 'history': {
                            const size = Math.max(0, parseInt(args[0]) || 0)

                            let history = client.getRoomHistory().map(msg =>
                                `msg|${v7.encodeV7(msg.author)}|${v7.encodeV7(msg.content)}|${msg.timestamp}|\n`
                            ).join('')

                            if(size) history = history.slice(-size)

                            send(socket, history)
                        } break

                        default: {
                            const previousRoom = client.room
                            const response = v7(client, command, args)

                            // Changing or leaving a text room also disconnects live voice.
                            if(client.room !== previousRoom && voiceParticipant) {
                                leaveVoice(voiceParticipant)
                                voiceParticipant = null
                            }

                            if(response && socket.readyState === ws.OPEN) {
                                socket.send(
                                    response.map(v => v7.encodeV7(v)).join('|') + '|\n'
                                )
                            }
                        }
                    }
                }
            } catch(e) {
                console.error(e)

                if(socket.readyState === ws.OPEN) {
                    const errorCode = e.message === 'unauthorized'
                        ? 'unauthorized'
                        : e.message === 'voice_not_joined'
                            ? 'voice_not_joined'
                            : 'voice_failed'

                    socket.send(`err|${errorCode}|\n`)
                }
            }
        })

        socket.send(`hello|v7|${v7.encodeV7(core.servername)}|\n`)
    })
}

module.exports = WSServer
