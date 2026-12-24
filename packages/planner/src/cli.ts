#!/usr/bin/env node
import { runPlannerCli } from './command.js';

await runPlannerCli(process.argv.slice(2), process);
