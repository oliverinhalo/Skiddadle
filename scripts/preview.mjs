// Redraws public/preview.png, the picture chat apps show beside a link.
// Run with the site running: node scripts/preview.mjs http://localhost:5173
import { chromium } from 'playwright';
import sharp from 'sharp';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, colorScheme: 'light' });
await page.goto(process.argv[2] ?? 'http://localhost:5173');
await page.addStyleTag({ content: `
  .home { grid-template: 1fr / 660px 1fr !important; }
  .home-foot, .home .icon-button { display: none !important; }
  .home-head { align-self: center !important; padding: 0 0 0 48px !important; }
  .chase-box { grid-area: 1 / 2 !important; }
  .lede { font-size: 38px !important; }
` });
await page.waitForTimeout(2500);
const shot = await page.screenshot();
await sharp(shot).png({ palette: true, quality: 90 }).toFile('public/preview.png');
await browser.close();
