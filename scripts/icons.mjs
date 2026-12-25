// Redraws every icon from public/icon.svg. Run with: node scripts/icons.mjs
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import sharp from 'sharp';

const svg = readFileSync('public/icon.svg', 'utf8');
const square = svg.replace(' rx="116"', '');
/** The artwork alone, shrunk to sit inside a launcher's mask. */
const art = (scale) =>
  svg.replace(/<rect[^>]*\/>/, '').replace('translate(256 256)', `translate(256 256) scale(${scale})`);
const png = (source, size, file) =>
  sharp(Buffer.from(source), { density: 300 }).resize(size, size).png().toFile(file);

await png(svg, 192, 'public/icon-192.png');
await png(svg, 512, 'public/icon-512.png');
await png(square, 512, 'public/icon-maskable.png');
await png(square, 180, 'public/apple-touch-icon.png');

const res = 'android/app/src/main/res';
if (existsSync(res)) {
  const scale = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
  for (const [name, k] of Object.entries(scale)) {
    await png(svg, 48 * k, `${res}/mipmap-${name}/ic_launcher.png`);
    await png(svg.replace('rx="116"', 'rx="256"'), 48 * k, `${res}/mipmap-${name}/ic_launcher_round.png`);
    await png(art(0.78), 108 * k, `${res}/mipmap-${name}/ic_launcher_foreground.png`);
  }
  for (const dir of readdirSync(res).filter((d) => d.startsWith('drawable'))) {
    const file = `${res}/${dir}/splash.png`;
    if (!existsSync(file)) continue;
    const { width, height } = await sharp(readFileSync(file)).metadata();
    await splash(width, height, file);
  }
}
const ios = 'ios/App/App/Assets.xcassets';
if (existsSync(ios)) {
  await sharp(Buffer.from(square), { density: 300 }).resize(1024, 1024).flatten({ background: '#10162f' }).png()
    .toFile(`${ios}/AppIcon.appiconset/AppIcon-512@2x.png`);
  for (const file of readdirSync(`${ios}/Splash.imageset`).filter((f) => f.endsWith('.png'))) {
    await splash(2732, 2732, `${ios}/Splash.imageset/${file}`);
  }
}

async function splash(width, height, file) {
  const size = Math.round(Math.min(width, height) * 0.3);
  const icon = await sharp(Buffer.from(art(1)), { density: 300 }).resize(size, size).png().toBuffer();
  await sharp({ create: { width, height, channels: 3, background: '#10162f' } })
    .composite([{ input: icon }]).png().toFile(file);
}
