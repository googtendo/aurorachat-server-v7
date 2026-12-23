window.addEventListener('load', () => {
    let mode = 'login'
    let loggedIn = false

    const credentials = {
        login: '',
        passwd: ''
    }

    const urlregex = /(https?:\/\/[^\s]+)/g
    const embed_endpoint = '/embeds'

    const socket = new WebSocket(
        `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.hostname}:7071/`
    )

    socket.binaryType = 'arraybuffer'

    let recorder = null
    let recordingStream = null
    let pendingVoice = null
    const voiceQueue = []

    const welcomediv = document.getElementById('welcome')
    const rulespage = document.getElementById('rulespage')
    const rulesdiv = document.getElementById('rules')
    const loginform = document.getElementById('loginform')
    const registerform = document.getElementById('registerform')
    const chatui = document.getElementById('chatui')
    const messagesdiv = document.getElementById('messages')
    const msginput = document.getElementById('msginput')
    const roominput = document.getElementById('roominput')
    const servernamediv = document.getElementById('servername')
    const motdbtn = document.getElementById('motdbtn')
    const embedbtn = document.getElementById('embedbtn')
    const voicebtn = document.getElementById('voicebtn')

    const voicechat = document.getElementById('voicechat')
    const voicechatJoinBtn = document.getElementById('voicechat-join')
    const voicechatMuteBtn = document.getElementById('voicechat-mute')
    const voicechatParticipants = document.getElementById('voicechat-participants')
    const voicechatAudio = document.getElementById('voicechat-audio')

    if(voicechat) {
        voicechat.hidden = true
        voicechat.style.setProperty('display', 'none', 'important')
    }

    if(voicechatMuteBtn) {
        voicechatMuteBtn.hidden = true
    }

    let voiceChatStream = null
    let voiceChatId = null
    let voiceChatMuted = false
    const voicePeers = new Map()
    const voicePeerElements = new Map()

    const voiceIceServers = {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' }
        ]
    }

    function showVoicePanel() {
        if(!voicechat) return
        voicechat.hidden = false
        voicechat.style.setProperty('display', 'block', 'important')
    }

    function hideVoicePanel() {
        if(!voicechat) return
        voicechat.hidden = true
        voicechat.style.setProperty('display', 'none', 'important')
    }

    function encodeV7(n) {
        if(!n) return ''
        return n.replaceAll('%', '%25')
            .replaceAll('|', '%7C')
            .replaceAll('\n', '%0A')
    }

    function sendV7(data) {
        if(socket.readyState !== WebSocket.OPEN) return false
        socket.send(data.map(v => encodeV7(String(v))).join('|') + '|\n')
        return true
    }

    function tryLogin(cmd, login, passwd) {
        sendV7([cmd, login, passwd])
        credentials.login = login
        credentials.passwd = passwd
    }

    function sendMsg(msg) {
        sendV7(['msg', msg])
    }

    function joinRoom(room) {
        if(voiceChatId || voiceChatStream) leaveVoiceChat()
        hideVoicePanel()
        sendV7(['join', room])
        clearMessages()
        voiceQueue.length = 0
        sendV7(['history'])
        document.getElementById('room').value = room
    }

    function getMOTD() {
        sendV7(['motd'])
    }

    function clearMessages() {
        messagesdiv.innerHTML = ''
    }

    function urlify(text) {
        return text.replace(
            urlregex,
            '<a href="$1" target="_blank" rel="noopener">$1</a>'
        )
    }

    function loadNextVoice() {
        if(pendingVoice || voiceQueue.length === 0) return
        if(socket.readyState !== WebSocket.OPEN) return

        pendingVoice = voiceQueue.shift()

        if(!sendV7(['voice', 'download', pendingVoice.id])) {
            pendingVoice.loading.innerText = 'Unable to load audio'
            pendingVoice = null
            loadNextVoice()
        }
    }

    function encodeVoiceData(value) {
        const bytes = new TextEncoder().encode(value)
        let binary = ''
        for(let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i])
        }
        return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
    }

    function decodeVoiceData(value) {
        const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
        const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4))
        const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
        return new TextDecoder().decode(bytes)
    }

    function renderVoiceParticipants() {
        voicechatParticipants.innerHTML = ''

        if(voiceChatId) {
            const self = document.createElement('span')
            self.className = 'voicechat-participant'
            self.innerText = `${credentials.login} (you${voiceChatMuted ? ', muted' : ''})`
            voicechatParticipants.append(self)
        }

        for(const [id, peer] of voicePeers) {
            const item = document.createElement('span')
            item.className = 'voicechat-participant'
            item.innerText = `${peer.name}${peer.muted ? ' (muted)' : ' (talking)'}`
            voicechatParticipants.append(item)
        }
    }

    function sendVoiceSignal(targetId, kind, value) {
        sendV7(['voicechat', 'signal', targetId, kind, encodeVoiceData(JSON.stringify(value))])
    }

    function removeVoicePeer(peerId) {
        const peer = voicePeers.get(peerId)
        if(peer?.connection) peer.connection.close()
        voicePeers.delete(peerId)

        const audio = voicePeerElements.get(peerId)
        if(audio) {
            audio.srcObject = null
            audio.remove()
        }

        voicePeerElements.delete(peerId)
        renderVoiceParticipants()
    }

    function ensureVoicePeer(peerId, peerName) {
        if(voicePeers.has(peerId)) {
            const existing = voicePeers.get(peerId)
            if(peerName) existing.name = peerName
            return existing
        }

        const connection = new RTCPeerConnection(voiceIceServers)
        const peer = {
            id: peerId,
            name: peerName || 'Participant',
            muted: false,
            connection,
            pendingIce: []
        }

        voicePeers.set(peerId, peer)

        if(voiceChatStream) {
            for(const track of voiceChatStream.getTracks()) {
                connection.addTrack(track, voiceChatStream)
            }
        }

        connection.onicecandidate = event => {
            if(event.candidate) {
                sendVoiceSignal(peerId, 'ice', event.candidate.toJSON())
            }
        }

        connection.ontrack = event => {
            let audio = voicePeerElements.get(peerId)

            if(!audio) {
                audio = document.createElement('audio')
                audio.autoplay = true
                audio.playsInline = true
                audio.style.display = 'none'
                voicechatAudio.append(audio)
                voicePeerElements.set(peerId, audio)
            }

            if(event.streams && event.streams[0]) {
                audio.srcObject = event.streams[0]
            } else {
                audio.srcObject = new MediaStream([event.track])
            }

            audio.play().catch(() => {})
        }

        connection.onconnectionstatechange = () => {
            if(connection.connectionState === 'failed') {
                console.warn('Voice connection failed.')
            }
        }

        renderVoiceParticipants()
        return peer
    }

    async function drainVoiceIce(peer) {
        while(peer.pendingIce.length && peer.connection.remoteDescription) {
            const candidate = peer.pendingIce.shift()
            try {
                await peer.connection.addIceCandidate(candidate)
            } catch(error) {
                console.warn('Could not add voice ICE candidate:', error)
            }
        }
    }

    async function handleVoiceSignal(peerId, peerName, kind, encodedPayload) {
        const peer = ensureVoicePeer(peerId, peerName)
        const payload = JSON.parse(decodeVoiceData(encodedPayload))

        if(kind === 'offer') {
            await peer.connection.setRemoteDescription(payload)
            await drainVoiceIce(peer)

            const answer = await peer.connection.createAnswer()
            await peer.connection.setLocalDescription(answer)
            sendVoiceSignal(peerId, 'answer', peer.connection.localDescription)
        } else if(kind === 'answer') {
            await peer.connection.setRemoteDescription(payload)
            await drainVoiceIce(peer)
        } else if(kind === 'ice') {
            if(peer.connection.remoteDescription) {
                await peer.connection.addIceCandidate(payload)
            } else {
                peer.pendingIce.push(payload)
            }
        } else if(kind === 'mute' || kind === 'unmute') {
            peer.muted = kind === 'mute'
            renderVoiceParticipants()
        }
    }

    async function createVoiceOffer(peerId, peerName) {
        const peer = ensureVoicePeer(peerId, peerName)

        try {
            const offer = await peer.connection.createOffer()
            await peer.connection.setLocalDescription(offer)
            sendVoiceSignal(peerId, 'offer', peer.connection.localDescription)
        } catch(error) {
            console.error('Could not create voice offer:', error)
        }
    }

    async function joinVoiceChat() {
        if(voiceChatId || voiceChatStream) return

        if(!navigator.mediaDevices?.getUserMedia) {
            alert('Microphone access requires HTTPS or localhost.')
            return
        }

        if(!window.RTCPeerConnection) {
            alert('This browser does not support WebRTC voice chat.')
            return
        }

        try {
            voiceChatStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true
                }
            })

            if(!sendV7(['voicechat', 'join'])) {
                voiceChatStream.getTracks().forEach(track => track.stop())
                voiceChatStream = null
                throw new Error('Not connected to the server.')
            }

            voicechatJoinBtn.disabled = true
            voicechatMuteBtn.hidden = true
            voicechatMuteBtn.disabled = true
        } catch(error) {
            if(voiceChatStream) {
                voiceChatStream.getTracks().forEach(track => track.stop())
                voiceChatStream = null
            }

            voicechatJoinBtn.disabled = false
            voicechatJoinBtn.innerText = 'Join Voice'
            voicechatMuteBtn.hidden = true
            voicechatMuteBtn.disabled = true
            hideVoicePanel()
            alert(error.message || error)
        }
    }

    function leaveVoiceChat(sendLeave = true) {
        if(sendLeave && voiceChatId) sendV7(['voicechat', 'leave'])

        for(const peerId of [...voicePeers.keys()]) {
            removeVoicePeer(peerId)
        }

        if(voiceChatStream) {
            voiceChatStream.getTracks().forEach(track => track.stop())
            voiceChatStream = null
        }

        voiceChatId = null
        voiceChatMuted = false

        voicechatJoinBtn.disabled = false
        voicechatJoinBtn.innerText = 'Join Voice'

        voicechatMuteBtn.hidden = true
        voicechatMuteBtn.disabled = true
        voicechatMuteBtn.innerText = 'Mute'

        voicechatParticipants.innerHTML = ''
        voicechatAudio.innerHTML = ''

        hideVoicePanel()
    }

    function toggleVoiceMute() {
        if(!voiceChatStream) return

        voiceChatMuted = !voiceChatMuted

        for(const track of voiceChatStream.getAudioTracks()) {
            track.enabled = !voiceChatMuted
        }

        voicechatMuteBtn.innerText = voiceChatMuted ? 'Unmute' : 'Mute'

        for(const peerId of voicePeers.keys()) {
            sendVoiceSignal(peerId, voiceChatMuted ? 'mute' : 'unmute', {})
        }

        renderVoiceParticipants()
    }

    async function encodeMP3(blob) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext
        const context = new AudioContextClass()

        try {
            const audio = await context.decodeAudioData(await blob.arrayBuffer())
            const channels = Math.min(audio.numberOfChannels, 2)

            const encoder = new lamejs.Mp3Encoder(channels, audio.sampleRate, 128)
            const left = audio.getChannelData(0)
            const right = channels === 2 ? audio.getChannelData(1) : null
            const output = []
            const chunkSize = 1152

            for(let i = 0; i < left.length; i += chunkSize) {
                const end = Math.min(i + chunkSize, left.length)
                const l = new Int16Array(end - i)
                const r = right ? new Int16Array(end - i) : null

                for(let j = i; j < end; j++) {
                    l[j - i] = Math.max(-32768, Math.min(32767, left[j] * 32767))

                    if(r) {
                        r[j - i] = Math.max(-32768, Math.min(32767, right[j] * 32767))
                    }
                }

                const data = r ? encoder.encodeBuffer(l, r) : encoder.encodeBuffer(l)
                if(data.length) output.push(new Uint8Array(data))
            }

            const end = encoder.flush()
            if(end.length) output.push(new Uint8Array(end))

            return new Blob(output, { type: 'audio/mpeg' })
        } finally {
            await context.close()
        }
    }

    async function startRecording() {
        if(!navigator.mediaDevices?.getUserMedia) {
            throw new Error('Microphone recording is unavailable. Use localhost or HTTPS.')
        }

        if(typeof lamejs === 'undefined') {
            throw new Error('MP3 encoder did not load. Check your internet connection.')
        }

        recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true })

        try {
            recorder = new MediaRecorder(recordingStream)
        } catch(e) {
            recordingStream.getTracks().forEach(track => track.stop())
            recordingStream = null
            throw e
        }

        const chunks = []

        recorder.ondataavailable = e => {
            if(e.data.size) chunks.push(e.data)
        }

        recorder.onstop = async () => {
            try {
                voicebtn.innerText = 'Converting...'

                const recording = new Blob(chunks, {
                    type: recorder.mimeType || 'audio/webm'
                })

                const mp3 = await encodeMP3(recording)

                if(mp3.size > 5 * 1024 * 1024) {
                    throw new Error('Voice message is too large (5 MB maximum).')
                }

                if(socket.readyState !== WebSocket.OPEN) {
                    throw new Error('Not connected to the server.')
                }

                socket.send('voice|upload|\n')
                socket.send(await mp3.arrayBuffer())
            } catch(e) {
                alert(e.message || e)
            } finally {
                if(recordingStream) {
                    recordingStream.getTracks().forEach(track => track.stop())
                    recordingStream = null
                }

                recorder = null
                voicebtn.classList.remove('recording')
                voicebtn.innerText = 'Record'
            }
        }

        recorder.start()
        voicebtn.classList.add('recording')
        voicebtn.innerText = 'Stop'
    }

    function onMessage(author, msg, timestamp) {
        const msgdiv = document.createElement('div')
        const authordiv = document.createElement('div')
        const sendtimespan = document.createElement('span')
        const contentdiv = document.createElement('div')

        msgdiv.classList.add('msg')
        authordiv.classList.add('msg-author')
        sendtimespan.classList.add('msg-time')
        contentdiv.classList.add('msg-content')

        authordiv.innerText = author

        if(msg.startsWith('voice:')) {
            const id = msg.slice(6)
            const loading = document.createElement('span')
            loading.innerText = 'Loading...'

            const audio = document.createElement('audio')
            audio.controls = true
            audio.hidden = true
            audio.preload = 'none'
            audio.style.width = '220px'

            contentdiv.append(loading, audio)
            voiceQueue.push({ id, loading, audio })
            loadNextVoice()
        } else {
            contentdiv.innerText = msg
            contentdiv.innerHTML = urlify(contentdiv.innerHTML)
        }

        authordiv.append(sendtimespan)
        msgdiv.append(authordiv, contentdiv)

        try {
            const t = parseInt(timestamp) * 1000
            if(isNaN(t)) throw new Error('Invalid timestamp')

            const d = new Date(t)
            sendtimespan.innerText =
                `${d.getHours()}:${d.getMinutes() < 10 ? '0' : ''}${d.getMinutes()}`
        } catch(e) {}

        try {
            const embedurl = new URL(msg)

            if(embedurl.host !== window.location.host) throw new Error('CORS')
            if(!embedurl.pathname.startsWith(embed_endpoint)) throw new Error('CORS')

            const img = new Image()
            img.src = embedurl.href
            img.className = 'embedimg'
            msgdiv.append(img)
        } catch(e) {}

        messagesdiv.append(msgdiv)
        messagesdiv.scrollTop = messagesdiv.scrollHeight
    }

    socket.addEventListener('message', e => {
        if(typeof e.data !== 'string') {
            if(!pendingVoice || !pendingVoice.ready) return

            const url = URL.createObjectURL(
                new Blob([e.data], { type: 'audio/mpeg' })
            )

            pendingVoice.audio.src = url
            pendingVoice.audio.hidden = false
            pendingVoice.loading.remove()

            pendingVoice = null
            loadNextVoice()
            return
        }

        const msgs = e.data.trim().split('\n')

        for(const msg of msgs) {
            if(!msg) continue

            const [command, ...args] = msg.split('|')
                .map(v => decodeURIComponent(v).trim())

            console.log(command, args)

            switch(command) {
                case 'err':
                    if(!loggedIn) {
                        alert(args.join('\n').trim())
                        location.reload()
                    } else if(pendingVoice) {
                        pendingVoice.loading.innerText = 'Unable to load audio'
                        pendingVoice = null
                        loadNextVoice()
                    } else {
                        alert(args.join('\n').trim())
                    }
                    break

                case 'ok':
                    if(mode === 'login') {
                        loggedIn = true
                        joinRoom('general')

                        loginform.style.display = 'none'
                        registerform.style.display = 'none'
                        chatui.style.display = 'flex'
                    }
                    break

                case 'hello':
                    if(args[0].toLowerCase() !== 'v7') {
                        alert('This server is not a v7 server!')
                        mode = 'badprotocol'
                        socket.close()
                        break
                    }

                    servernamediv.innerText = args[1]
                    break

                case 'ipbanned':
                    mode = 'ipbanned'
                    break

                case 'msg':
                    onMessage(...args)
                    break

                case 'rules': {
                    const [rules] = args
                    rulespage.style.display = 'inherit'
                    rulesdiv.innerText = rules
                    break
                }

                case 'motd': {
                    const [motd] = args
                    alert(`Message of the day:\n\n${motd}`)
                    break
                }

                case 'voicechat':
                    if(args[0] === 'joined') {
                        voiceChatId = args[1]
                        showVoicePanel()

                        voicechatJoinBtn.disabled = false
                        voicechatJoinBtn.innerText = 'Leave Voice'
                        voicechatMuteBtn.hidden = false
                        voicechatMuteBtn.disabled = false

                        let participants = []

                        try {
                            participants = JSON.parse(decodeVoiceData(args[2]))
                        } catch(error) {
                            console.error('Invalid voice participant list:', error)
                        }

                        for(const participant of participants) {
                            ensureVoicePeer(participant.id, participant.name)

                            if(voiceChatId < participant.id) {
                                createVoiceOffer(participant.id, participant.name)
                            }
                        }

                        renderVoiceParticipants()
                    } else if(args[0] === 'peer_join') {
                        if(voiceChatId) {
                            const peerId = args[1]
                            const peerName = args[2]

                            ensureVoicePeer(peerId, peerName)

                            if(voiceChatId < peerId) {
                                createVoiceOffer(peerId, peerName)
                            }
                        }
                    } else if(args[0] === 'peer_leave') {
                        removeVoicePeer(args[1])
                    } else if(args[0] === 'signal') {
                        handleVoiceSignal(args[1], args[2], args[3], args[4])
                            .catch(error => {
                                console.error('Voice signaling error:', error)
                            })
                    } else if(args[0] === 'left') {
                        leaveVoiceChat(false)
                    }
                    break

                case 'voice':
                    if(args[0] === 'file' && pendingVoice) {
                        if(args[1] === pendingVoice.id) {
                            pendingVoice.ready = true
                        }
                    }

                    if(args[0] === 'uploaded') {
                        console.log('Voice message uploaded!')
                    }
                    break
            }
        }
    })

    socket.addEventListener('close', () => {
        leaveVoiceChat(false)
        hideVoicePanel()

        if(mode === 'badprotocol') return

        if(mode === 'ipbanned') {
            welcomediv.innerHTML = `<h1>You're IP-Banned.</h1>`
            return
        }

        location.reload()
    })

    document.getElementById('welcome-login').addEventListener('click', () => {
        welcomediv.style.display = 'none'
        loginform.style.display = 'inherit'
        sendV7(['rules'])
    })

    document.getElementById('welcome-register').addEventListener('click', () => {
        welcomediv.style.display = 'none'
        registerform.style.display = 'inherit'
        sendV7(['rules'])
    })

    document.getElementById('rulesclose').addEventListener('click', () => {
        rulespage.style.display = 'none'
    })

    loginform.addEventListener('submit', e => {
        e.preventDefault()
        const { login, passwd } = loginform.elements
        tryLogin('login', login.value, passwd.value)
        passwd.value = ''
    })

    registerform.addEventListener('submit', e => {
        e.preventDefault()
        const { login, passwd, passwd2 } = registerform.elements

        if(passwd.value !== passwd2.value) {
            alert('Passwords must match!')
            passwd.value = ''
            passwd2.value = ''
            return
        }

        tryLogin('register', login.value, passwd.value)
        passwd.value = ''
        passwd2.value = ''
    })

    msginput.addEventListener('submit', e => {
        e.preventDefault()
        const { msg } = msginput.elements
        sendMsg(msg.value)
        msg.value = ''
    })

    roominput.addEventListener('submit', e => {
        e.preventDefault()
        const { room } = roominput.elements
        joinRoom(room.value)
    })

    motdbtn.addEventListener('click', getMOTD)

    voicechatMuteBtn.addEventListener('click', toggleVoiceMute)

    voicechatJoinBtn.addEventListener('click', () => {
        if(voiceChatId || voiceChatStream) {
            leaveVoiceChat()
        } else {
            joinVoiceChat()
        }
    })

    voicebtn.addEventListener('click', async () => {
        if(recorder && recorder.state === 'recording') {
            recorder.stop()
            return
        }

        try {
            await startRecording()
        } catch(e) {
            alert(e.message || e)

            if(recordingStream) {
                recordingStream.getTracks().forEach(track => track.stop())
                recordingStream = null
            }

            voicebtn.classList.remove('recording')
            voicebtn.innerText = 'Record'
        }
    })

    embedbtn.addEventListener('click', () => {
        const fileinput = document.createElement('input')
        fileinput.type = 'file'
        fileinput.accept = 'image/png,image/jpeg,image/gif'

        fileinput.addEventListener('change', async () => {
            try {
                const files = fileinput.files
                if(!files || !files.length) return

                const [file] = files
                const buffer = await file.arrayBuffer()

                const res = await fetch(embed_endpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': file.type,
                        'Authorization': `V7 ${encodeV7(credentials.login)}|${encodeV7(credentials.passwd)}|`
                    },
                    body: buffer
                })

                if(res.status !== 200) {
                    alert(`Upload request gave status code ${res.status}`)
                    return
                }

                const eid = await res.text()
                const embedlink = new URL(
                    `${embed_endpoint}/${eid}`,
                    window.location
                )

                sendMsg(embedlink.href)
            } catch(e) {
                alert(e)
            }
        })

        fileinput.click()
    })
})
