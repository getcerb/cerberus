// Render the canonical vector assets. Run from repository root: node site/scripts/render-brand.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { B } from '../src/brand.js';
const PUB = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const { chromium } = createRequire(join(PUB, '..', '..', 'package.json'))('playwright');
const svg = name => readFileSync(join(PUB, name), 'utf8');
const browser = await chromium.launch();
try {
 const page = await browser.newPage({ deviceScaleFactor: 1 });
 for (const [file, size] of [['favicon-32.png',32],['favicon-48.png',48],['apple-touch-icon.png',180],['cerb-coin.png',1024]]) {
  await page.setViewportSize({width:size,height:size});
  await page.setContent(`<style>html,body{margin:0;background:#061b20;width:100%;height:100%}body{display:grid;place-items:center}svg{width:92%;height:92%}</style>${svg('mark.svg')}`);
  writeFileSync(join(PUB,file),await page.screenshot());
  console.log('wrote',file);
 }
 const png=readFileSync(join(PUB,'favicon-32.png')), head=Buffer.alloc(22);
 head.writeUInt16LE(1,2);head.writeUInt16LE(1,4);head.writeUInt8(32,6);head.writeUInt8(32,7);head.writeUInt16LE(1,10);head.writeUInt16LE(32,12);head.writeUInt32LE(png.length,14);head.writeUInt32LE(22,18);
 writeFileSync(join(PUB,'favicon.ico'),Buffer.concat([head,png]));
 await page.setViewportSize({width:1200,height:630});
 await page.setContent(`<style>
 html,body{margin:0;background:#061b20;color:#a5f5df;width:1200px;height:630px;overflow:hidden}
 .seal{position:absolute;width:330px;height:330px;left:40px;top:185px}.seal svg{width:100%;height:100%}
 .word{position:absolute;left:390px;top:255px;width:735px}.word svg{width:100%}
 .domain{position:absolute;right:76px;bottom:74px;font:500 25px Arial,sans-serif;letter-spacing:.01em}
 </style><div class="seal">${svg('mark.svg')}</div><div class="word">${svg('wordmark.svg')}</div><div class="domain">${new URL(B.site).hostname}</div>`);
 writeFileSync(join(PUB,'og.png'),await page.screenshot());console.log('wrote og.png');
} finally {await browser.close();}
const supplied=process.env.VITE_SITE_URL || B.site;
let base=null;
if(supplied){const u=new URL(supplied);if(u.protocol!=='https:' || u.username || u.password || u.search || u.hash)throw new Error('Use the final public HTTPS site URL');base=u.href.replace(/\/$/,'');}
const metadata={name:B.name,symbol:B.ticker,description:'Cerberus is a hash-signature toolkit on Elysium: hash-signature lockboxes, in-vault swaps, signed launches and an ECDSA tripwire. CERB is a standard Montra token paired with HYPE.',image:base?`${base}/cerb-coin.png`:null,website:base};
writeFileSync(join(PUB,'cerb-metadata.json'),JSON.stringify(metadata,null,2)+'\n');
console.log(base?'Metadata URLs set.':'Metadata DRAFT: image and website await the final domain.');
