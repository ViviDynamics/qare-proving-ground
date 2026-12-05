#!/usr/bin/env node
import { runCli } from '../src/cli.js'
import { createServices } from '../src/services.js'

const { db, jobDeps } = createServices()
process.exitCode = await runCli(process.argv.slice(2), { db, jobDeps })
db.close()
