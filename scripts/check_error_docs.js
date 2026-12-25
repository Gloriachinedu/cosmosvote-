#!/usr/bin/env node
// Checks docs/errors.md and frontend/src/errors.ts against the ContractError
// enums in the contracts, so a new or renumbered error cannot go undocumented.
'use strict';

const fs = require('fs');
const path = require('path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const problems = [];

function pairs(text, regex, nameFirst = true) {
  const map = new Map();
  for (const [, a, b] of text.matchAll(regex)) {
    const [name, code] = nameFirst ? [a, b] : [b, a];
    if (map.has(name)) problems.push(`${name} is listed twice`);
    map.set(name, Number(code));
  }
  return map;
}

function contractErrors(file) {
  const body = read(file).match(/pub enum ContractError \{([\s\S]*?)\n\}/);
  const errors = body ? pairs(body[1], /^\s*(\w+)\s*=\s*(\d+),/gm) : new Map();
  if (errors.size === 0) throw new Error(`No ContractError variants found in ${file}`);
  return errors;
}

function split(text, marker, file) {
  const at = text.indexOf(marker);
  if (at < 0) throw new Error(`"${marker}" not found in ${file}`);
  return [text.slice(0, at), text.slice(at)];
}

function compare(label, expected, actual, requireAll = true) {
  for (const [name, code] of expected) {
    if (!actual.has(name)) {
      if (requireAll) problems.push(`${label}: ${name} (${code}) is missing`);
    } else if (actual.get(name) !== code) {
      problems.push(`${label}: ${name} is ${actual.get(name)}, contract says ${code}`);
    }
  }
  for (const name of actual.keys()) {
    if (!expected.has(name)) problems.push(`${label}: ${name} is not a contract error`);
  }
}

const governance = contractErrors('contracts/governance/src/types.rs');
const token = contractErrors('contracts/token/src/types.rs');

const [governanceDocs, rest] = split(read('docs/errors.md'), '## Token Contract Errors', 'docs/errors.md');
const [tokenDocs, mapping] = split(rest, '## Frontend Error Mapping', 'docs/errors.md');
compare('errors.md governance', governance, pairs(governanceDocs, /^#### `(\w+)` — code (\d+)$/gm));
compare('errors.md token', token, pairs(tokenDocs, /^\| (\d+) \| `(\w+)` \|/gm, false));

const [governanceUi, tokenUi] = split(
  read('frontend/src/errors.ts'), 'export const TOKEN_ERROR_MESSAGES', 'frontend/src/errors.ts');
const uiEntry = /^ {2}(\w+): \{\s*code: (\d+),/gm;
const uiGovernance = pairs(governanceUi, uiEntry);
const uiToken = pairs(tokenUi, uiEntry);
compare('errors.ts governance', governance, uiGovernance);
compare('errors.ts token', token, uiToken, false);

compare('errors.md mapping (governance)', uiGovernance, pairs(mapping, /^\| Governance \| (\d+) \| `(\w+)` \|/gm, false));
compare('errors.md mapping (token)', uiToken, pairs(mapping, /^\| Token \| (\d+) \| `(\w+)` \|/gm, false));

if (problems.length > 0) {
  console.error(`Error documentation is out of date:\n${problems.map(p => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`Error documentation matches ${governance.size} governance and ${token.size} token errors.`);
