// Cut a release and (optionally) ship it to main. Every push to main goes through here, so main only ever moves
// to a tagged version with a CHANGELOG entry.
//
//   npm run release -- patch|minor|major [--push]
//
//   patch  fixes and polish (the footer shows major.minor, so it doesn't change)
//   minor  something new a player would notice: a screen, a mode, a view, a setting
//   major  saves, URLs or settings stop being compatible
//
// Steps: clean tree on `testing` → `npm run build` must pass → bump package.json + lock → prepend CHANGELOG.md
// with the commit subjects since the last tag → commit "Release vX.Y.Z" → annotated tag. With --push: push
// testing and the tag, then fast-forward main to the same commit (never a force push; it stops if main moved).
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const sh = (cmd, opts = {}) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts }).trim();
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const die = (msg) => { console.error(`release: ${msg}`); process.exit(1); };

const level = process.argv[2];
const push = process.argv.includes('--push');
if (!['patch', 'minor', 'major'].includes(level)) die('usage: npm run release -- patch|minor|major [--push]');

if (sh('git rev-parse --abbrev-ref HEAD') !== 'testing') die('release from the testing branch');
if (sh('git status --porcelain')) die('working tree is not clean; commit or stash first');

run('git fetch origin --tags');
const behind = sh('git rev-list --count HEAD..origin/testing');
if (behind !== '0') die(`testing is ${behind} commit(s) behind origin/testing; pull first`);
// main must be an ancestor of testing, so shipping is a plain fast-forward
try { sh('git merge-base --is-ancestor origin/main HEAD'); } catch { die('origin/main has commits testing lacks; merge main into testing first'); }

const lastTag = sh('git describe --tags --abbrev=0 --match "v*"');
const subjects = sh(`git log --no-merges --format=%s ${lastTag}..HEAD`).split('\n').filter((s) => s && !/^Release v\d/.test(s));
if (!subjects.length) die(`nothing new since ${lastTag}`);

run('npm test');
run('npm run check:audio');
console.log('release: building…');
run('npm run build');

run(`npm version ${level} --no-git-tag-version`);
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const tag = `v${version}`;
const date = new Date().toISOString().slice(0, 10);

const head = '# Changelog\n\nEvery version that reached main (the live site). Newest first.\n';
const prev = existsSync('CHANGELOG.md') ? readFileSync('CHANGELOG.md', 'utf8').replace(head, '').trimStart() : '';
const entry = `## ${tag} — ${date}\n\n${subjects.map((s) => `- ${s}`).join('\n')}\n`;
writeFileSync('CHANGELOG.md', `${head}\n${entry}\n${prev}`.trimEnd() + '\n');

run('git add package.json package-lock.json CHANGELOG.md');
run(`git commit -m "Release ${tag}"`);
run(`git tag -a ${tag} -m "${tag}"`);
console.log(`release: ${tag} committed and tagged`);

if (push) {
  run('git push origin testing');
  run(`git push origin ${tag}`);
  run('git push origin testing:main'); // fast-forward only: git refuses if main has moved
  try { run('git fetch . testing:main'); } catch { /* local main is optional */ }
  console.log(`release: ${tag} is on main; the Pages deploy runs from there`);
} else {
  console.log(`release: not pushed. To ship: git push origin testing ${tag} && git push origin testing:main`);
}
