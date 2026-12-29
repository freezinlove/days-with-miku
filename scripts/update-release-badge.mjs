import { readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('发行徽章仅支持稳定版版本号');

// Allow seven more pixels per extra digit without stretching the label.
const width = 98 + (version.length - 5) * 7;
writeFileSync('docs/images/release.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="Release v${version}">
  <linearGradient id="shine" x2="0" y2="1">
    <stop stop-color="#fff" stop-opacity=".08"/>
    <stop offset="1" stop-opacity=".15"/>
  </linearGradient>
  <clipPath id="corners"><rect width="100%" height="20" rx="3"/></clipPath>
  <g clip-path="url(#corners)">
    <rect width="100%" height="20" fill="#286b69"/>
    <rect width="54" height="20" fill="#555"/>
    <rect width="100%" height="20" fill="url(#shine)"/>
  </g>
  <g fill="white" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="27" y="14">Release</text>
    <text x="${(54 + width) / 2}" y="14">v${version}</text>
  </g>
</svg>
`);
