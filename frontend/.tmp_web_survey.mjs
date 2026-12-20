import { chromium } from '@playwright/test';
const b = await chromium.launch({headless:true});
const p = await b.newPage({viewport:{width:1440,height:900}});
await p.goto('https://lijiadong.cn/login', {waitUntil:'domcontentloaded', timeout:30000});
await p.waitForTimeout(2000);
console.log('URL', p.url());
console.log('TITLE', await p.title());
console.log((await p.locator('body').innerText()).slice(0,500));
await b.close();
