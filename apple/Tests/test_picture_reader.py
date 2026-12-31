"""TEST the real web reader with an authenticated loopback image on macOS."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from secrets import token_hex
from subprocess import run
from tempfile import TemporaryDirectory
from threading import Thread

APPLE = Path(__file__).resolve().parents[1]
PAGE = b"""<!doctype html><title>TEST pending</title>
<div class="eyebrow"></div><div class="preview"></div>
<script src="/original.js"></script><script src="/reader.js"></script><script src="/test.js"></script>"""
SCRIPT = b"""
'use strict';
const message={id:'TEST'};
const data={capabilities:{}};
async function api(method,{id,part}){
  if(method!=='message'||id!=='TEST'||part!=='TEST')throw Error();
  const response=await fetch('/inline.png');
  if(!response.ok)throw Error();
  return {base64:btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer())))};
}
function verify(){
  if(globalThis.dayfoldPictures!==true || window.webkit?.messageHandlers?.dayfoldPictures)throw Error();
  const area=document.querySelector('.preview');
  area.addEventListener('load',event=>{
    const img=event.target;
    if(img.naturalWidth>0 && img.src.startsWith('blob:'+location.origin+'/'))original();
  },true);
  area.addEventListener('error',()=>{document.title='TEST failed'},true);
  const runs=[{image:'part:TEST',alt:'TEST inline image'}];
  const body={attachments:[{part:'TEST',size:4096}],blocks:[{kind:'p',runs}]};
  if(!mailReader.formatted(message,body,''))throw Error();
}
// The sender's own layout must show the same embedded picture.
function original(){
  const body={attachments:[{part:'TEST',size:4096}],cids:{'pic@test':'TEST'},blocks:[],
    html:'<table><tr><td><img src="cid:pic@test" alt="TEST"></td></tr></table>'};
  if(!mailReader.formatted(message,body,'')){document.title='TEST failed';return}
  const check=setInterval(()=>{
    const img=document.querySelector('.mail-original')?.shadowRoot.querySelector('img');
    if(img?.naturalWidth>0 && img.src.startsWith('blob:'+location.origin+'/')){
      clearInterval(check);document.title='TEST passed';
    }
  },50);
}
try{verify()}catch{document.title='TEST failed'}
"""


class TestServer(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.headers.get('Host') != f'127.0.0.1:{self.server.server_port}':
            return self.send_error(403)
        if self.path == '/inline.png':
            if self.headers.get('Cookie') != self.server.cookie:
                return self.send_error(403)
            self.server.authorized = True
        asset = self.server.assets.get(self.path)
        if not asset:
            return self.send_error(404)
        content_type, data = asset
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; frame-src 'none'")
        if self.path == '/':
            self.send_header('Set-Cookie', self.server.cookie + '; Path=/; HttpOnly; SameSite=Strict')
        self.end_headers()
        self.wfile.write(data)


def main():
    with TemporaryDirectory(prefix='dayfold-TEST-') as directory:
        executable = Path(directory) / 'TEST-reader'
        sources = ['ServerOrigin', 'BrowserAddress', 'PictureData', 'PictureLoader', 'PictureBridge']
        run(['xcrun', 'swiftc', '-swift-version', '5', '-parse-as-library',
             *(f'Shared/{name}.swift' for name in sources),
             'Tests/PictureReaderTests.swift', '-o', executable], cwd=APPLE, timeout=120, check=True)
        with ThreadingHTTPServer(('127.0.0.1', 0), TestServer) as server:
            icon = APPLE / 'Shared/Assets.xcassets/AppIcon.appiconset/mac-16.png'
            server.assets = {
                '/': ('text/html', PAGE), '/test.js': ('text/javascript', SCRIPT),
                '/reader.js': ('text/javascript', (APPLE.parent / 'public/reader.js').read_bytes()),
                '/original.js': ('text/javascript', (APPLE.parent / 'public/original.js').read_bytes()),
                '/inline.png': ('image/png', icon.read_bytes()),
            }
            server.cookie = 'TEST=' + token_hex(24)
            server.authorized = False
            Thread(target=server.serve_forever, daemon=True).start()
            try:
                run([executable, str(server.server_port), directory], timeout=40, check=True)
                if not server.authorized:
                    raise RuntimeError('TEST inline image was never requested')
            finally:
                server.shutdown()
    print('TEST authenticated inline image decoded in both mail views under native content rules')


if __name__ == '__main__':
    main()
