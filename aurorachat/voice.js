const fs = require('fs/promises')
const path = require('path')
const crypto = require('crypto')

const directory = path.join(__dirname, 'data', 'voicechat')
const maxSize = 5 * 1024 * 1024

async function init() {
    await fs.mkdir(directory, { recursive: true })
}

async function save(client, buffer) {
    if(!client?.user || !client.room) {
        throw new Error('unauthorized')
    }

    if(!Buffer.isBuffer(buffer) || buffer.length > maxSize || buffer.length < 4) {
        throw new Error('invalid_audio')
    }

    const hasID3 = buffer.subarray(0, 3).toString() === 'ID3'
    const hasFrame = buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0

    if(!hasID3 && !hasFrame) {
        throw new Error('invalid_mp3')
    }

    const id = crypto.randomUUID()

    const metadata = {
        id,
        author: client.user.login,
        room: client.room,
        timestamp: Date.now()
    }

    const audioPath = path.join(directory, `${id}.mp3`)
    const metadataPath = path.join(directory, `${id}.json`)

    const temporaryAudioPath = path.join(directory, `${id}.tmp`)
    const temporaryMetadataPath = path.join(directory, `${id}.json.tmp`)

    try {
        await fs.writeFile(temporaryAudioPath, buffer, { flag: 'wx' })

        await fs.writeFile(
            temporaryMetadataPath,
            JSON.stringify(metadata),
            { flag: 'wx' }
        )

        await fs.rename(temporaryAudioPath, audioPath)
        await fs.rename(temporaryMetadataPath, metadataPath)

        return metadata
    } catch(error) {
        await fs.rm(temporaryAudioPath, { force: true }).catch(() => {})
        await fs.rm(temporaryMetadataPath, { force: true }).catch(() => {})
        await fs.rm(audioPath, { force: true }).catch(() => {})
        throw error
    }
}

async function get(client, id) {
    if(!client?.user || !client.room) {
        throw new Error('unauthorized')
    }

    if(typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) {
        throw new Error('invalid_id')
    }

    let metadata

    try {
        metadata = JSON.parse(
            await fs.readFile(path.join(directory, `${id}.json`), 'utf8')
        )
    } catch(error) {
        throw new Error('voice_not_found')
    }

    if(metadata.id !== id) {
        throw new Error('invalid_metadata')
    }

    if(metadata.room !== client.room) {
        throw new Error('access_denied')
    }

    let audio

    try {
        audio = await fs.readFile(path.join(directory, `${id}.mp3`))
    } catch(error) {
        throw new Error('voice_not_found')
    }

    return {
        metadata,
        audio
    }
}

module.exports = {
    init,
    save,
    get
}
