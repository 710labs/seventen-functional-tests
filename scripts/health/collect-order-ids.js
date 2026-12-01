#!/usr/bin/env node
const fs = require('node:fs')

const inputFile = process.argv[2] || 'order_ids.txt'
const files = process.argv[2] ? [inputFile] : ['order_ids.txt', 'order_id.txt']
const ids = [...new Set(files.flatMap(file => fs.existsSync(file)
	? fs.readFileSync(file, 'utf8').split(/\r?\n/).map(value => value.trim()).filter(Boolean) : []))]
if (ids.some(id => !/^[1-9]\d*$/.test(id))) throw new Error('Recorded order IDs must be positive integers')
const json = JSON.stringify(ids)

console.log(`Collected ${ids.length} unique order ID(s): ${json}`)
if (process.env.GITHUB_OUTPUT) {
	fs.appendFileSync(process.env.GITHUB_OUTPUT, `order_ids_json=${json}\norderID=${ids[0] || ''}\n`)
}
if (process.argv[3]) {
	fs.writeFileSync(process.argv[3], `${json}\n`)
}
