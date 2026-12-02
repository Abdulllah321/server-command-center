import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const releasesDir = path.join(repoRoot, 'releases');
const updateCheckerPath = path.join(repoRoot, 'src', 'lib', 'update-checker.ts');

fs.mkdirSync(releasesDir, { recursive: true });

// 1. Collect git tags & dates
const tagLines = execSync(
  `git for-each-ref --sort=-v:refname --format="%(refname:short)|%(creatordate:short)|%(subject)" refs/tags/v*`,
  { cwd: repoRoot, encoding: 'utf8' }
)
  .trim()
  .split(/\r?\n/)
  .filter(Boolean);

const tags = tagLines.map((line) => {
  const [tag, date, ...subjParts] = line.split('|');
  return { tag: tag.trim(), date: (date || '').trim(), subject: subjParts.join('|').trim() };
});

// Include current package.json version if not tagged yet
const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
if (pkgJson?.version) {
  const pkgTag = `v${pkgJson.version}`;
  if (!tags.some((t) => t.tag === pkgTag)) {
    const today = new Date().toISOString().slice(0, 10);
    tags.unshift({ tag: pkgTag, date: today, subject: `Release ${pkgTag}` });
  }
}

// 2. Parse DOCUMENTED_CHANGELOGS from src/lib/update-checker.ts
const updateCheckerSrc = fs.readFileSync(updateCheckerPath, 'utf8');
const match = updateCheckerSrc.match(
  /export const DOCUMENTED_CHANGELOGS:\s*Record<string,\s*DocumentedRelease>\s*=\s*(\{[\s\S]*?\n\});/
);

let documented = {};
if (match) {
  // Evaluate the plain object literal safely in an isolated Function
  documented = new Function(`return ${match[1]};`)();
}

// 3. Migrate legacy root release_notes_v*.md files into releases/v*.md
for (const entry of fs.readdirSync(repoRoot)) {
  const legacyMatch = entry.match(/^release_notes_(v\d+\.\d+\.\d+)\.md$/);
  if (legacyMatch) {
    const ver = legacyMatch[1];
    const srcPath = path.join(repoRoot, entry);
    const destPath = path.join(releasesDir, `${ver}.md`);
    const content = fs.readFileSync(srcPath, 'utf8');
    fs.writeFileSync(destPath, content.replace(/\r\n/g, '\n'), 'utf8');
    fs.unlinkSync(srcPath);
    console.log(`Migrated ${entry} -> releases/${ver}.md`);
  }
}

function renderReleaseMarkdown(tagInfo, doc) {
  const ver = tagInfo.tag;
  const cleanVer = ver.replace(/^v/, '');
  const lines = [
    `# Server Command Center ${ver}`,
    ``,
    `- **Release Date**: ${tagInfo.date || 'N/A'}`,
    `- **GitHub Release**: https://github.com/Abdulllah321/server-command-center/releases/tag/${ver}`,
    `- **Windows Installer**: \`Server.Command.Center_${cleanVer}_x64-setup.exe\``,
    `- **Portable Binary**: \`server-command-center.exe\``,
    ``,
    `---`,
    ``,
  ];

  if (doc) {
    if (doc.summary) {
      lines.push(`## Summary`, ``, doc.summary, ``);
    }
    if (doc.highlights?.length) {
      lines.push(`## Highlights`, ``, ...doc.highlights.map((h) => `- ${h}`), ``);
    }
    if (doc.features?.length) {
      lines.push(`## Features`, ``, ...doc.features.map((f) => `- ${f}`), ``);
    }
    if (doc.fixes?.length) {
      lines.push(`## Fixes`, ``, ...doc.fixes.map((f) => `- ${f}`), ``);
    }
    if (doc.performance?.length) {
      lines.push(`## Performance`, ``, ...doc.performance.map((p) => `- ${p}`), ``);
    }
  } else {
    lines.push(`## Summary`, ``, tagInfo.subject || `Release ${ver}`, ``);
  }

  return lines.join('\n').trimEnd() + '\n';
}

// 4. Ensure every tag has releases/vX.Y.Z.md
for (const tagInfo of tags) {
  const filePath = path.join(releasesDir, `${tagInfo.tag}.md`);
  if (!fs.existsSync(filePath)) {
    const doc = documented[tagInfo.tag];
    fs.writeFileSync(filePath, renderReleaseMarkdown(tagInfo, doc), 'utf8');
    console.log(`Created releases/${tagInfo.tag}.md`);
  }
}

// 5. Generate releases/README.md (Index)
const indexLines = [
  `# Server Command Center — Releases & Changelog Index`,
  ``,
  `All versioned releases, release notes, and changelogs for **Server Command Center** (Powered by [Falah Tech](https://falah-tech.com)).`,
  ``,
  `- **Full Consolidated Changelog**: [CHANGELOG.md](./CHANGELOG.md)`,
  `- **Latest Release**: [${tags[0]?.tag || 'v1.3.9'}](./${tags[0]?.tag || 'v1.3.9'}.md) (${tags[0]?.date || ''})`,
  `- **GitHub Releases**: https://github.com/Abdulllah321/server-command-center/releases`,
  ``,
  `## All Releases`,
  ``,
  `| Version | Date | Summary | Notes | GitHub |`,
  `| :--- | :--- | :--- | :--- | :--- |`,
];

for (const tagInfo of tags) {
  const doc = documented[tagInfo.tag];
  const rawSummary = doc?.summary || tagInfo.subject || `Release ${tagInfo.tag}`;
  const shortSummary = rawSummary.replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 140) + (rawSummary.length > 140 ? '...' : '');
  const latestBadge = tagInfo.tag === tags[0]?.tag ? ' **(Latest)**' : '';
  indexLines.push(
    `| \`${tagInfo.tag}\`${latestBadge} | ${tagInfo.date} | ${shortSummary} | [${tagInfo.tag}.md](./${tagInfo.tag}.md) | [GitHub](https://github.com/Abdulllah321/server-command-center/releases/tag/${tagInfo.tag}) |`
  );
}

indexLines.push(
  ``,
  `---`,
  ``,
  `*Generated and kept in sync via \`node scripts/sync-releases.mjs\`.*`,
  ``
);

fs.writeFileSync(path.join(releasesDir, 'README.md'), indexLines.join('\n'), 'utf8');

// 6. Generate releases/CHANGELOG.md (Consolidated Changelog)
const changelogLines = [
  `# Changelog`,
  ``,
  `All notable changes to **Server Command Center** are documented here. Individual release notes live in [\`releases/\`](./README.md).`,
  ``,
  `---`,
  ``,
];

for (const tagInfo of tags) {
  const doc = documented[tagInfo.tag];
  changelogLines.push(`## [${tagInfo.tag}](https://github.com/Abdulllah321/server-command-center/releases/tag/${tagInfo.tag}) — ${tagInfo.date}`);
  changelogLines.push(`*Full notes: [${tagInfo.tag}.md](./${tagInfo.tag}.md)*`);
  changelogLines.push(``);
  if (doc?.summary) {
    changelogLines.push(doc.summary, ``);
  } else if (tagInfo.subject) {
    changelogLines.push(tagInfo.subject, ``);
  }
  if (doc?.highlights?.length) {
    changelogLines.push(`### Highlights`, ...doc.highlights.map((h) => `- ${h}`), ``);
  }
  if (doc?.features?.length) {
    changelogLines.push(`### Features`, ...doc.features.map((f) => `- ${f}`), ``);
  }
  if (doc?.fixes?.length) {
    changelogLines.push(`### Fixes`, ...doc.fixes.map((f) => `- ${f}`), ``);
  }
  if (doc?.performance?.length) {
    changelogLines.push(`### Performance`, ...doc.performance.map((p) => `- ${p}`), ``);
  }
  changelogLines.push(`---`, ``);
}

fs.writeFileSync(path.join(releasesDir, 'CHANGELOG.md'), changelogLines.join('\n'), 'utf8');
console.log(`Synced ${tags.length} releases into releases/README.md and releases/CHANGELOG.md`);
