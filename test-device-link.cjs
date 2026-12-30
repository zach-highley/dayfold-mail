'use strict';
// TEST. In-memory HTTP adapter with a fictional configured origin. Set
// ENGINE=webkit or ENGINE=chromium for optional offline layout checks.
const assert = require('node:assert/strict');
const {handler} = require('./http.cjs');
const address = 'https://mail.example.test:8443';
const target = 'dayfold://connect?server=https%3A%2F%2Fmail.example.test%3A8443';
const peer = '192.0.2.42';
let reads = 0;

async function request(url, {origin = address, ip = peer, allowed = true, method = 'GET', headers = {}} = {}) {
  const unavailable = () => { reads++; throw Error('TEST setup must not access data'); };
  const serve = handler({origin, permitted: ip => ip === peer, device: () => allowed && 'TEST-Peer',
    read: unavailable, management: {dispatch: unavailable}, choices: {version: unavailable}});
  const result = {headers:{}};
  await serve({socket:{remoteAddress:ip}, url, method, headers:{host:new URL(origin).host, ...headers}}, {
    setHeader(name, value) { result.headers[name.toLowerCase()] = value; },
    writeHead(status, headers) {
      result.status = status;
      for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    },
    end(body) { result.body = body; }
  });
  return result;
}

async function server() {
  const page = await request('/connect'), css = await request('/connect.css');
  for (const response of [page,css]) {
    assert.equal(response.status,200);
    assert.equal(response.headers['cache-control'],'private, no-store');
    assert.equal(response.headers['referrer-policy'],'no-referrer');
    assert.match(response.headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.equal(response.headers.location,undefined);
    assert.equal(response.headers['set-cookie'],undefined);
    assert.equal(response.headers['x-dayfold-protocol'],undefined);
  }
  assert.match(page.headers['content-type'],/^text\/html/);
  assert.match(css.headers['content-type'],/^text\/css/);
  assert.doesNotMatch(page.body,/<(?:script|style|iframe|form)\b|\sstyle=|\/api\/|TEST-Peer|192\.0\.2\.42/i);
  assert.doesNotMatch(css.body,/@import|url\(/i);
  assert.ok(page.body.includes('>' + address + '</code>'));
  assert.ok(page.body.includes('<a href="' + target + '">Open in Dayfold</a>'));
  assert.deepEqual([...page.body.matchAll(/(?:src|href)="([^"]+)"/g)].map(m=>m[1]),
    ['/icon.png','/connect.css','/icon.png',target]);

  for (const origin of ['https://mail.example.test','https://192.0.2.42','https://[::1]']) {
    const page = await request('/connect',{origin});
    assert.equal(page.status,200);
    assert.ok(page.body.includes('dayfold://connect?server=' + encodeURIComponent(origin) + '"'));
  }
  const outside = {'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'};
  assert.equal((await request('/connect',{headers:outside})).status,200);
  assert.equal((await request('/api/status',{headers:outside})).status,403);
  assert.equal((await request('/connect',{headers:{...outside,'sec-fetch-dest':'iframe'}})).status,403);
  for (const path of ['/connect','/connect.css']) {
    for (const options of [{ip:'192.0.2.99'},{allowed:false},{headers:{host:'other.example.test'}},
      {headers:{'sec-fetch-site':'cross-site'}},{headers:{...outside,origin:'https://other.example.test'}}]) {
      const out = await request(path, options);
      assert.equal(out.status,403);
      assert.equal(out.body,'');
    }
    for (const origin of ['http://127.0.0.1:8811','https://mail.example.test.','https://mail.example.test/',
      'https://mail.example.test:443','https://mail.example.test:0','https://user@mail.example.test',
      'https://mail.example.test?key=TEST','https://mail.example.test/next']) {
      assert.equal((await request(path,{origin})).status,404);
    }
    for (const method of ['POST','PUT','HEAD']) assert.equal((await request(path,{method})).status,404);
  }
  for (const path of ['/connect?server=other.example.test','/connect/','/connect.css?origin=TEST']) {
    assert.equal((await request(path)).status,403);
  }
  const probe = await request('/',{method:'HEAD'});
  assert.equal(probe.headers['x-dayfold-protocol'],'1');
  assert.equal(reads,0);
  console.log('TEST server setup, HTTPS handoff and peer checks passed');
}

async function layout(engine) {
  const browser = await require('playwright')[engine].launch();
  try {
    for (const [width,height] of [[320,568],[390,844],[1024,780]]) {
      const mobile = width < 500, errors = [];
      const page = await browser.newPage({viewport:{width,height},isMobile:mobile,hasTouch:mobile,
        colorScheme:width === 390 ? 'dark' : 'light',serviceWorkers:'block'});
      page.on('pageerror', () => errors.push('script'));
      await page.route('**/*',async route=>{
        const url = new URL(route.request().url());
        if (url.origin !== address || !['/connect','/connect.css','/icon.png'].includes(url.pathname) || url.search) {
          errors.push('unexpected request');
          return route.abort();
        }
        const result = await request(url.pathname);
        await route.fulfill(result);
      });
      await page.goto(address + '/connect');
      const button = page.getByRole('link',{name:'Open in Dayfold'});
      assert.equal(await button.getAttribute('href'),target);
      assert.equal(await page.locator('code').textContent(),address);
      const bounds = await button.boundingBox();
      assert.ok(bounds && bounds.height >= 44 && bounds.y + bounds.height < height);
      assert.ok(await page.locator('img').evaluate(el=>el.naturalWidth > 0));
      if (process.env.TEST_DIR) await page.screenshot({path:require('node:path').join(
        process.env.TEST_DIR, 'device-link-' + engine + '-' + width + '.png'),fullPage:true});
      await page.evaluate(()=>{
        document.querySelector('code').textContent = 'https://' + ('m'.repeat(60) + '.').repeat(4) + 'test:8443';
        document.documentElement.style.fontSize = '200%';
      });
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth));
      await button.focus();
      assert.ok(await button.evaluate(el=>document.activeElement === el));
      await page.close();
      assert.deepEqual(errors,[]);
    }
    assert.equal(reads,0);
    console.log('TEST setup page, mobile and desktop passed in ' + engine);
  } finally { await browser.close(); }
}

server().then(()=>process.env.ENGINE && layout(process.env.ENGINE))
  .catch(error=>{ console.error(error); process.exitCode = 1; });
