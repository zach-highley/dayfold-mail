"""Project email HTML into a bounded reader model. No HTML or CSS is rendered."""
import base64 as _rd64
import re as _rd
from html.parser import HTMLParser as _ReaderParser
from urllib.parse import unquote as _rd_unquote, urlsplit as _rd_split

_RD_VOID = set("area base br col embed hr img input link meta param source track wbr".split())
_RD_HIDE = set("head title script style template noscript iframe object svg math canvas audio video select textarea".split())
_RD_FLOW = set("p address article aside body center div dl dt dd figure figcaption footer header main nav section "
               "table caption tbody thead tfoot tr td th ul ol".split())
_RD_KIND = dict(h1='h1', h2='h2', h3='h3', h4='h3', h5='h3', h6='h3', li='li', blockquote='quote', pre='pre')
_RD_DROP = _rd.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b\u202a-\u202e\u2066-\u2069\ufeff]')
_RD_ACTION = _rd.compile(r'(?:^|[\s_-])(?:(?:mcn?|mce|mj)?button(?:content(?:container)?|link)?|btn|cta)'
                         r'(?=$|[\s_-])', _rd.I)
_RD_LAYOUT = {'table', 'tr', 'td', 'th', 'div', 'center'}


def _rd_link(value, image=False):
    url = value.strip()
    if not url or len(url) > 8192 or _RD_DROP.search(url) or _rd.search(r'[\s\\<>"`]', url):
        return ''
    try:
        parsed = _rd_split(url)
        if parsed.scheme not in (('https',) if image else ('http', 'https')):
            return ''
        if not parsed.hostname or parsed.username is not None or parsed.port == 0 or '%' in parsed.netloc:
            return ''
        host = parsed.hostname
        if ':' not in host:
            labels = host.rstrip('.').encode('idna').decode('ascii').split('.')
            if any(not _rd.fullmatch(r'[\w-]{1,63}', part, _rd.ASCII) for part in labels):
                return ''
        return parsed.scheme + url[url.index(':'):]
    except (ValueError, UnicodeError):
        return ''


def _rd_dimensions(kind, data):
    # Check the declared raster format and canvas before returning any data URI.
    def number(i, n, order='big'):
        return int.from_bytes(data[i:i+n], order)
    if kind == 'png' and data.startswith(b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR'):
        if b'IDAT' in data[33:] and data.endswith(b'IEND\xaeB`\x82'):
            return number(16, 4), number(20, 4)
    if kind == 'gif' and data[:6] in (b'GIF87a', b'GIF89a') and b',' in data[13:] and data.endswith(b';'):
        return number(6, 2, 'little'), number(8, 2, 'little')
    if kind == 'webp' and data[:4] == b'RIFF' and data[8:12] == b'WEBP' and len(data) == 8 + number(4, 4, 'little'):
        mode = data[12:16]
        if mode == b'VP8 ' and data[23:26] == b'\x9d\x01\x2a':
            return number(26, 2, 'little') & 16383, number(28, 2, 'little') & 16383
        if mode == b'VP8L' and data[20:21] == b'/':
            bits = number(21, 4, 'little')
            return (bits & 16383) + 1, ((bits >> 14) & 16383) + 1
        if mode == b'VP8X' and len(data) > 38 and any(x in data[30:] for x in (b'VP8 ', b'VP8L')):
            return number(24, 3, 'little') + 1, number(27, 3, 'little') + 1
    if kind == 'jpeg' and data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'):
        i = 2
        while i + 10 < len(data) and data[i] == 255:
            marker, length = data[i+1], number(i+2, 2)
            if length < 2 or i + 2 + length >= len(data):
                break
            if marker in (192, 193, 194) and length >= 11 and b'\xff\xda' in data[i+2+length:]:
                return number(i+7, 2), number(i+5, 2)
            i += 2 + length
    return 0, 0


def _rd_inline(src):
    prefix, _, payload = src.partition(',')
    match = _rd.fullmatch(r'data:image/(png|gif|jpeg|webp);base64', prefix.lower())
    if not match or len(payload) > 360000:
        return ''
    try:
        payload = ''.join(payload.split())
        data = _rd64.b64decode(payload, validate=True)
    except ValueError:
        return ''
    if len(data) > 256 * 1024:
        return ''
    width, height = _rd_dimensions(match[1], data)
    if min(width, height) <= 2 or max(width, height) > 8192 or width * height > 24000000:
        return ''
    return prefix.lower() + ',' + _rd64.b64encode(data).decode('ascii')


def _rd_style(attrs):
    result = {}
    for item in attrs.get('style', '').lower().split(';'):
        key, _, value = item.partition(':')
        result[key.strip()] = _rd.sub(r'!\s*important\s*$', '', value).strip()
    return result


def _rd_hidden(tag, attrs, css):
    name = attrs.get('class', '') + ' ' + attrs.get('id', '')
    return (tag in _RD_HIDE or 'hidden' in attrs or css.get('display') == 'none' or
            css.get('visibility') in ('hidden', 'collapse') or
            _rd.fullmatch(r'0(?:\.0+)?', css.get('opacity', '')) or
            _rd.search(r'(?:^|[\s_-])(?:mcn?|mce)?(?:pre[-_]?header(?:[-_]?text)?|preview[-_]?text)(?=$|[\s_-])', name, _rd.I) or
            tag in _RD_LAYOUT and all(_rd.fullmatch(r'[012](?:px)?', css.get(k, attrs.get(k, '')).strip())
                                      for k in ('width', 'height')) or
            any(css.get(k) in ('0', '0px') for k in ('max-height', 'height')) and css.get('overflow') == 'hidden')


def _rd_action(attrs):
    name = attrs.get('class', '') + ' ' + attrs.get('id', '')
    return attrs.get('role', '').lower() == 'button' or bool(_RD_ACTION.search(name))


def _rd_button(attrs, css, cell):
    def defined(key):
        return css.get(key, '') not in ('', '0', '0px', 'transparent', 'none', 'inherit', 'initial', 'unset')

    return bool(cell or _rd_action(attrs) or
                any(defined(k) for k in ('background', 'background-color', 'border-radius')) or
                defined('padding') and css.get('display') in ('inline-block', 'block'))


class _Reader(_ReaderParser):
    def __init__(self, cids):
        super().__init__(convert_charrefs=True)
        self.cids = cids
        self.stack = [('', {'kind': 'p'})]
        self.blocks, self.runs = [], []
        self.events = self.total = self.images = self.inline = self.links = self.run_count = 0

    def flush(self):
        if not self.runs:
            return
        if 'text' in self.runs[-1]:
            self.runs[-1]['text'] = self.runs[-1]['text'].rstrip(' \n')
            if not self.runs[-1]['text']:
                self.runs.pop()
        if any('image' in r or r['text'].strip(' \t\r\n\u200c\u200d\u2060') for r in self.runs):
            self.blocks.append({'kind': self.kind, 'runs': self.runs})
        self.runs = []
        if len(self.blocks) > 2048:
            raise ValueError

    def append(self, item):
        if not self.runs:
            self.kind = self.stack[-1][1]['kind']
        self.run_count += 1
        self.links += len(item.get('href', ''))
        if self.run_count > 4096 or self.links > 512000:
            raise ValueError
        self.runs.append(item)

    def handle_data(self, data):
        state = self.stack[-1][1]
        if state.get('hide') or state.get('zero'):
            return
        text = _RD_DROP.sub('', data)
        last = self.runs[-1] if self.runs else {}
        if state['kind'] != 'pre':
            text = _rd.sub(r'\s+', ' ', text)
            if not last or last.get('text', '').endswith((' ', '\n')):
                text = text.lstrip(' ')
        if not text:
            return
        self.total += len(text)
        if self.total > 100000:
            raise ValueError
        props = {k: state[k] for k in ('bold', 'italic', 'href', 'button') if state.get(k)}
        if ('text' in last and len(last['text']) < 8192 and len(last) == len(props)+1 and
                all(last.get(k) == v for k, v in props.items())):
            last['text'] += text
        else:
            self.append(dict(text=text, **props))

    def picture(self, attrs, css, state):
        src = attrs.get('src', '').strip()
        dims = {}
        for key in ('width', 'height'):
            for value in (attrs.get(key, ''), css.get(key, ''), css.get('max-' + key, '')):
                match = _rd.fullmatch(r'(\d{1,5})(?:\.\d+)?(?:px)?', value.strip(), _rd.I)
                if match:
                    pixels = int(match[1])
                    if pixels <= 2:
                        return
                    if pixels <= 8192:
                        dims[key] = pixels
        alt = ' '.join(_RD_DROP.sub('', attrs.get('alt', '')).split())[:512]
        if src[:4].lower() == 'cid:':
            cid = _rd_unquote(src[4:]).strip('<>')
            handle = self.cids.get(cid)
            valid = isinstance(handle, str) and len(handle) <= 128 and _rd.fullmatch(r'[0-9]+(?:\.[0-9]+)*', handle)
            image = 'part:' + handle if valid else ''
        elif src[:5].lower() == 'data:':
            image = _rd_inline(src)
            encoded = image.partition(',')[2]
            self.inline += len(encoded)//4*3 - encoded.count('=')
            if self.inline > 512 * 1024:
                raise ValueError
        else:
            image = _rd_link(src, image=True)
        if not image:
            # An image-only action can still have a usable label. Keep only
            # its outer link, never reconstruct or request a missing picture.
            if (alt and state.get('href') and not state.get('zero') and
                    (src[:4].lower() == 'cid:' or _rd_link('https:' + src if src.startswith('//') else src))):
                state['anchor'].setdefault('alt', alt)
            return
        self.images += 1
        if self.images > 80:
            raise ValueError
        item = dict(image=image, alt=alt, **dims)
        if state.get('href'):
            item['href'] = state['href']
        self.append(item)

    def handle_starttag(self, tag, pairs):
        self.events += 1
        if self.events > 20000 or len(self.stack) > 128 or len(pairs) > 128:
            raise ValueError
        if tag == 'body':
            self.handle_endtag('head')
        state = self.stack[-1][1].copy()
        attrs = {k: v or '' for k, v in pairs}
        css = _rd_style(attrs)
        if state.get('hide') or _rd_hidden(tag, attrs, css):
            state['hide'] = True
        elif tag == 'img':
            self.picture(attrs, css, state)
        elif tag == 'br':
            if self.runs:
                last = self.runs[-1]
                if 'text' not in last:
                    self.append({'text': '\n'})
                elif not last['text'].endswith('\n\n'):
                    last['text'] = last['text'].rstrip(' ') + '\n'
        elif tag == 'hr':
            self.flush()
            self.blocks.append({'kind': 'rule', 'runs': []})
            if len(self.blocks) > 2048:
                raise ValueError
        elif tag not in _RD_VOID:
            if state.get('button') and tag in _RD_FLOW:
                self.handle_data(' ')
            elif tag in _RD_KIND or tag in _RD_FLOW:
                self.flush()
                state['kind'] = _RD_KIND.get(tag, state['kind'])
            if tag in _RD_LAYOUT and _rd_action(attrs):
                state['action_wrap'] = True
            if tag in ('table', 'td'):
                fill = css.get('background-color') or css.get('background') or attrs.get('bgcolor')
                painted = fill and fill not in ('none', 'transparent', 'inherit', 'initial', 'unset')
                # A rounded, filled button can surround a paragraph or even
                # another layout table. A padded newsletter cell alone is weak.
                if painted and css.get('border-radius') not in (None, '', '0', '0px', 'none'):
                    state['rounded'] = True
                if tag == 'td':
                    state['cell'] = bool(painted and 'padding' in css)
            if tag in ('p', 'li', 'blockquote', 'pre'):
                state['cell'] = False
            if tag == 'a':
                state['href'] = _rd_link(attrs.get('href', ''))
                state['anchor'] = {'start': (self.total, self.images)}
                wrapper = state.get('cell') or state.get('action_wrap') or (state.get('rounded') and not self.runs)
                state['button'] = bool(state['href']) and _rd_button(attrs, css, wrapper)
                if state['button']:
                    self.flush()
                    # Responsive tables often zero the parent font to remove gaps.
                    # Recover only a linked action, never an explicitly hidden element.
                    if state.get('layout_zero'):
                        state['zero'] = False
            if 'font-size' in css:
                state['zero'] = css['font-size'] in ('0', '0px', '0pt')
                state['layout_zero'] = state['zero'] and tag in _RD_LAYOUT
            if not state.get('button'):
                if tag in ('strong', 'b', 'th') or css.get('font-weight') in ('bold', '600', '700', '800', '900'):
                    state['bold'] = True
                if tag in ('em', 'i') or css.get('font-style') == 'italic':
                    state['italic'] = True
        if tag not in _RD_VOID:
            self.stack.append((tag, state))

    def handle_endtag(self, tag):
        for i in range(len(self.stack)-1, 0, -1):
            key, state = self.stack[i]
            if key == tag:
                if not state.get('hide'):
                    if key == 'a':
                        anchor = state['anchor']
                        if anchor.get('alt') and anchor['start'] == (self.total, self.images):
                            self.total += len(anchor['alt'])
                            if self.total > 100000:
                                raise ValueError
                            self.flush()
                            self.append(dict(text=anchor['alt'], href=state['href'], button=True))
                            self.flush()
                    if state.get('button') and key in _RD_FLOW:
                        self.handle_data(' ')
                    elif key in _RD_FLOW or key in _RD_KIND or key == 'a' and state.get('button'):
                        self.flush()
                del self.stack[i:]
                break


def reader_blocks(html: str, cids: dict[str, str]) -> list:
    """Return data-only blocks. Use the existing plain view on an empty result."""
    if not isinstance(html, str) or len(html) > 1048576 or not isinstance(cids, dict):
        return []
    try:
        if len(html.encode('utf-8')) > 1048576:
            return []
        reader = _Reader(cids)
        reader.feed(html)
        # HTMLParser also buffers legitimate trailing text such as "AT&T".
        if reader.cdata_elem or reader.rawdata.startswith('<'):
            return []
        reader.close()
        reader.flush()
        return reader.blocks if any(b['runs'] for b in reader.blocks) else []
    except (AssertionError, ValueError, OverflowError):
        return []


def reader_original(html, cids):
    """Return the sender's bounded markup with opaque handles for its own pictures.

    The markup is untrusted. Only public/original.js may display it, after
    rebuilding every allowed element in an isolated root.
    """
    if not html or len(html) > 1024 * 1024:
        return {}
    known = {cid: part for cid, part in cids.items() if isinstance(part, str) and len(cid) <= 512
             and len(part) <= 128 and _rd.fullmatch(r'[0-9]+(?:\.[0-9]+)*', part)}
    return dict(html=html, cids=known)
