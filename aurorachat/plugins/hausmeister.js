const fs = require('fs')
const path = require('path')
const ejs = require('ejs')
/**
 * @param {import('../core')} core 
 * @param { {name: string, prefix: string} } config
 * @returns {Function} 
 */
function init(core, config) {
    /**
     * @param {String} m
     * @returns {String | undefined} 
     */
    function filterPrefix(m) {
        if(!m.startsWith(config.prefix)) return undefined
        return m.substring(config.prefix.length + 1)
    }
    
    /**
     * @typedef { { author: string, content: string } } Bulletin
     */
    const dataFilePath = path.join(core.datadir, 'bulletins.json')
    /**
     * @type { Object.<string, Bulletin[] | undefined> }
     */
    let bulletins = {}
    try {
        if (fs.existsSync(dataFilePath)) {
            const rawData = fs.readFileSync(dataFilePath, 'utf8')
            bulletins = JSON.parse(rawData)
            log('Loaded bulletin board data from bulletins.json')
        }
    } catch (err) {
        log('Error loading bulletins.json:', err)
        bulletins = {}
    }
    function saveBulletins() {
        try {
            fs.writeFileSync(dataFilePath, JSON.stringify(bulletins, null, 2), 'utf8')
        } catch (err) {
            log('Error saving bulletins.json:', err)
        }
    }
    function postBulletin(author, room, content) {
        if(!(room in bulletins))
            bulletins[room] = []
        bulletins[room].push({author, content})
        bulletins[room] = bulletins[room].slice(-config.bulletinLimit)
        saveBulletins()
    }

    /**
     * @param {import('../core').Message} msg 
     * @param {import('../core').CoreClient} client 
     * @returns {import('../core').Message}
     */
    function onmessage(msg, client) {
        if(msg.author === config.name) return msg
        if(msg.content === config.prefix) {
            client.onsend({
                author: config.name,
                content: `${msg.author}, use ${config.prefix} help for a command list.`
            })
            return undefined
        }
        const m = filterPrefix(msg.content)
        if(m) {
            const [command, ...args] = m.split(' ')
            switch(command) {
                case 'help': 
                    client.onsend({
                        author: config.name,
                        content: `Commands available:
help - Shows this
implode - Implodes you
fish - Fish
online - Shows how many clients are online
post <content> - Post a bulletin to the room's bulletin board
viewposts - View posts on the room's bulletin board
aurorashart - aurorashart
`
                    })
                break

                case 'implode':
                    core.pluginSend({
                        author: config.name,
                        room: msg.room,
                        content: `${msg.author} has imploded!`
                    })
                break

                case 'fish':
                    core.pluginSend({
                        author: config.name,
                        room: msg.room,
                        content: `fish`
                    })
                break

                case 'online': 
                    client.onsend({
                        author: config.name,
                        content: core.clients.length === 1 ? 'There is 1 client online.' : `There are ${core.clients.length} clients online.`
                    })
                break

                case 'post':
                    postBulletin(msg.author, msg.room, args.join(' ').replaceAll('\n', '\\n'))
                    client.onsend({
                        author: config.name,
                        content: 'Done, use !haus viewposts to see the bulletin board.'
                    })
                break

                case 'viewposts':
                    const board = bulletins[msg.room]
                    if(!board) {
                        client.onsend({
                            author: config.name,
                            content: 'The bulletin board is empty!'
                        })
                        break
                    }

                    const data = board.map(b => `${b.author} : ${b.content}`).join('\n')

                    client.onsend({
                        author: config.name,
                        content: data
                    })
                break

                case 'aurorashart':
                    core.pluginSend({
                        author: config.name,
                        room: msg.room,
                        content: `i aurorasharted`
                    })
                break

                case 'coolguy':
                    core.pluginSend({
                        author: config.name,
                        room: msg.room,
                        content: `you just got cooled!`
                    })
                break
                case 'jack':
                    core.pluginSend({
                        author: config.name,
                        room: msg.room,
                        content: `im jacking you.`
                    })
                break
                default:
                    client.onsend({
                        author: config.name,
                        content: `Unknown command "${command}", use ${config.prefix} help for a command list.`
                    })
            }
            if(client.user) client.user.addFlag('haus_wasseen')
            return undefined
        } else if(client.user) {
            setTimeout(() => {
                if(client.user.checkFlag('haus_wasseen')) return
                client.onsend({
                    author: config.name,
                    content: `Hey! It seems you're new here!\nI'm Hausmeister, send ${config.prefix} help for my commands.\nAnyways, have fun!`
                })
                client.user.addFlag('haus_wasseen')
            }, 1)
        }
        return msg
    }

    function log(...args) {
        console.log(config.name, ...args)
    }

    log('Loaded')

    if(core.express) {
        /**
         * @type {import('express').Express}
         */
        const app = core.express

        app.get('/hausmeister', (req, res) => {
            res.send(`<!DOCTYPE html>
<html>
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Hausmeister</title>
    </head>
    <body>
        <h1>Welcome to Hausmeister!</h1>
        <a href="/hausmeister/bulletin">Bulletin Board Viewer</a>
    </body>
</html>
`)
        })

        app.get('/hausmeister/bulletin', (req, res) => {
            if(!req.query.room) {
                res.redirect('/hausmeister/bulletin?room=general')
                return
            }

            let room = req.query.room.toString()
            while(room.startsWith('#')) room = room.slice(1)

            const TEMPLATE = `<!DOCTYPE html>
<html>
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Hausmeister - #<%= room %> Bulletin</title>
        <style>
            table, th, td {
                border: 1px solid #000;
            }

            th, td {
                padding: 0.25em;
            }
        </style>
    </head>
    <body>
        <h1>Bulletin for #<%= room %></h1>
        <fieldset>
            <legend><b>Change room</b></legend>
            <form>
                Room name: #<input type="text" name="room" value="<%= room %>">
                <button type="submit">Change</button>
            </form>
        </fieldset>
        <fieldset>
            <legend><b>Bulletin Board</b></legend>
            <% if(bulletins) { %>
                <table>
                    <tr>
                        <th><b>Username</b></th>
                        <th><b>Post</b></th>
                    </tr>
                    <% for(const b of bulletins.reverse()) { %>
                        <tr>
                            <td><%= b.author %></td>
                            <td><%= b.content %></td>
                        </tr>
                    <% } %>
                </table>
            <% } else { %>
                Hey, there's nothing here!<br>
                Why not post something here on AuC?
            <% } %>
        </fieldset>
    </body>
</html>
`
            const rendered = ejs.render(TEMPLATE, { room, bulletins: bulletins[room] })
            res.send(rendered)
        })

        app.get('/hausmeister/api', (req, res) => {
            res.send('HAUS OK\r\n')
        })

        app.get('/hausmeister/api/serverinfo', (req, res) => {
            const info = { servername: core.servername, onlinecount: core.clients.length }
            res.send(info)
        })

        app.get('/hausmeister/api/bulletin', (req, res) => {
            const rooms = Object.keys(bulletins)
            res.send(rooms)
        })

        app.get('/hausmeister/api/bulletin/:room', (req, res) => {
            const room = bulletins[req.params.room]
            if(!room)
                return res.status(404).end()
            res.send(room)
        })

        log('Express server found! Attached /hausmeister/ endpoints.')
    }

    return onmessage
}

module.exports = init
