"""TEST only. Synthetic email fragments and generated PNG fixtures, no mail access."""
from base64 import b64encode
from struct import pack
from unittest import TestCase, main
from unittest.mock import patch
from zlib import compress, crc32

if __package__:
    from .reader import reader_blocks
else:
    from reader import reader_blocks


def png(width, height, padding=0):
    def chunk(name, value):
        return pack('>I', len(value)) + name + value + pack('>I', crc32(name + value))
    data = b'\x89PNG\r\n\x1a\n'
    data += chunk(b'IHDR', pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
    if padding:
        data += chunk(b'tEXt', b'TEST\0' + b'X'*padding)
    data += chunk(b'IDAT', compress((b'\0' + b'\x11\x22\x33'*width)*height))
    return 'data:image/png;base64,' + b64encode(data + chunk(b'IEND', b'')).decode()


def runs(html, cids=None):
    return [run for block in reader_blocks(html, cids or {}) for run in block['runs']]


class ReaderTests(TestCase):
    def test_invitation(self):
        html = """
        <html><head><title>Hidden subject</title><style>.test {display:none}</style></head>
        <body><div class="preheader">TEST hidden preview</div>
        <table role="presentation"><tr><td><h1>TEST open studio</h1>
          <p>Meet <b>Robin</b> &amp; <i>Sam</i> on Friday.</p>
          <table><tr><td bgcolor="#0055ee" style="border-radius:8px">
          <a href="https://events.example.test/rsvp?a=1&amp;b=2"><span>Save</span> <b>my seat</b></a>
          </td></tr></table></td></tr><tr><td>&nbsp;</td></tr></table>
        <p>Or <a href="http://events.example.test/info">read <strong>more</strong></a>.</p></body></html>"""
        blocks = reader_blocks(html, {})
        self.assertEqual([b['kind'] for b in blocks], ['h1', 'p', 'p', 'p'])
        self.assertEqual(blocks[0]['runs'], [{'text': 'TEST open studio'}])
        self.assertEqual(blocks[1]['runs'], [{'text': 'Meet '}, {'text': 'Robin', 'bold': True},
                                              {'text': ' & '}, {'text': 'Sam', 'italic': True},
                                              {'text': ' on Friday.'}])
        self.assertEqual(blocks[2]['runs'], [dict(text='Save my seat', button=True,
                                                   href='https://events.example.test/rsvp?a=1&b=2')])
        url = 'http://events.example.test/info'
        self.assertEqual(blocks[3]['runs'], [dict(text='Or '), dict(text='read ', href=url),
                                              dict(text='more', href=url, bold=True), dict(text='.')])

    def test_structure_and_wrapping(self):
        blocks = reader_blocks("""<h2>TEST</h2><ul><li>one</li><li>two<br>lines</li></ul>
            <blockquote><p>Hi<br><br> there</p></blockquote><hr>
            <h3>Example</h3><pre>  a\n b\t c</pre><p>one   two\n three</p>""", {})
        self.assertEqual([b['kind'] for b in blocks], ['h2', 'li', 'li', 'quote', 'rule', 'h3', 'pre', 'p'])
        self.assertEqual([r['text'] for b in blocks for r in b['runs']],
                         ['TEST', 'one', 'two\nlines', 'Hi\n\nthere', 'Example', '  a\n b\t c', 'one two three'])
        self.assertEqual(runs('<p>&#8204;&nbsp;&#8204;</p>AT&T'), [dict(text='AT&T')])

    def test_outlook_conditional_and_mobile_button(self):
        html = """<!--[if mso]><v:roundrect>TEST duplicate</v:roundrect><![endif]-->
            <a style="display:inline-block; mso-hide:all; padding:12px" href="https://example.test/">
                <span>TEST reserve</span> <span>now</span></a>"""
        self.assertEqual(runs(html), [dict(text='TEST reserve now', button=True, href='https://example.test/')])

    def test_responsive_buttons_retain_one_label_and_their_own_addresses(self):
        html = """<style>.invite a {font-size:16px}</style>
          <table class="mcnButtonContentContainer" style="background-color:#0356ce">
            <tr><td><a href="https://events.example.test/reserve"><div>Reserve</div><b>a seat</b></a></td></tr>
          </table>
          <table><tr><td class="invite" style="font-size:0px">
            TEST spacer <a href="https://events.example.test/map" style="display:block;padding:16px">
             <span>View </span><em>map</em></a>
             <a href="https://events.example.test/skip">TEST hidden link</a>
          </td></tr></table>
          <a class="mcnButton" href="https://events.example.test/guest">Bring a guest</a>
          <div class="preview-card"><a href="https://events.example.test/faq">FAQ</a></div>"""
        self.assertEqual(runs(html), [
            dict(text='Reserve a seat', button=True, href='https://events.example.test/reserve'),
            dict(text='View map', button=True, href='https://events.example.test/map'),
            dict(text='Bring a guest', button=True, href='https://events.example.test/guest'),
            dict(text='FAQ', href='https://events.example.test/faq')])

    def test_actions_do_not_revive_hidden_elements(self):
        hidden = '<a class="mcnButton" href="https://events.example.test/">Hidden</a><img src="https://img.example.test/pixel">'
        for attrs in ('id="mcPreviewText"', 'class="mcnPreviewText"', 'class="email-preheader-text"',
                      'style="display:none ! important"', 'style="height:0;overflow:hidden"',
                      'style="width:1px;height:1px"', 'hidden'):
            self.assertEqual(runs(f'<div {attrs}>{hidden}</div><p>TEST</p>'), [dict(text='TEST')])
        html = """<td style="font-size:0"><a role="button" href="mailto:info@example.test">TEST ignore</a>
          <a class="btn" href="https://events.example.test/" style="font-size:0">TEST hidden</a>
          <a class="btn" href="https://events.example.test/"><img width="1" src="https://img.example.test/open"></a></td>"""
        self.assertEqual(runs(html), [])

    def test_nested_invitation_action_in_a_rounded_cell(self):
        url = 'https://beta.example.test/join'
        for tag in ('td', 'table'):
            for wrapper in ('<p>{}</p>', '<table><tr><td><p>{}</p></td></tr></table>'):
                link = f'<a href="{url}"><span>View in </span><strong>TestFlight</strong></a>'
                html = f'''<table><tr><td style="font-size:0">
                    <{tag} bgcolor="#07f" style="padding:8px;border-radius:11px">
                    {wrapper.format(link)}</{tag}>
                    <a href="{url}">TEST spacer</a>
                    <img src="https://img.example.test/pixel" height="1">
                    <img src="https://img.example.test/icon" width="48" alt="TEST">
                    </td></tr></table>'''
                with self.subTest(tag=tag, wrapper=wrapper):
                    self.assertEqual(runs(html), [
                        dict(text='View in TestFlight', href=url, button=True),
                        dict(image='https://img.example.test/icon', alt='TEST', width=48)])

    def test_rounded_cell_keeps_explicit_hiding_and_inline_prose(self):
        for attrs in ('class="preheader"', 'hidden', 'style="font-size:0"', 'style="display:none"',
                      'style="visibility:hidden"', 'style="max-height:0;overflow:hidden"'):
            html = f'''<td style="font-size:0px;background:#036;border-radius:8px">
                <p {attrs}><a href="https://beta.example.test/">TEST hidden</a></p>
                <p><a style="font-size:0" href="https://beta.example.test/">TEST hidden</a></p>
                <p><img width="1" src="https://img.example.test/open"></p></td>'''
            self.assertEqual(runs(html), [], attrs)
        html = '''<td style="background:#eee;border-radius:6px"><p>Read the
            <a href="https://beta.example.test/faq">FAQ</a>.</p></td>'''
        self.assertEqual(runs(html), [dict(text='Read the '), dict(text='FAQ', href='https://beta.example.test/faq'),
                                      dict(text='.')])

    def test_missing_image_only_buttons_keep_their_label_and_outer_address(self):
        for src in ('cid:missing@example.test', '//img.example.test/pass.png', 'http://img.example.test/pass.png'):
            html = f'''<a href="https://trip.example.test/boarding?seat=1&amp;gate=2"><span>
                <img src="{src}" width="240" alt="View  boarding &amp; seat">
                </span></a>'''
            self.assertEqual(runs(html), [dict(text='View boarding & seat', button=True,
                                                href='https://trip.example.test/boarding?seat=1&gate=2')], src)
        link = 'https://shop.example.test/offer'
        missing = '<img src="cid:missing" alt="TEST duplicate">'
        for content in (missing + 'See offer', 'See offer' + missing):
            self.assertEqual(runs(f'<a href="{link}">{content}</a>'), [dict(text='See offer', href=link)])
        self.assertEqual(runs(f'<a href="{link}">{missing}<img src="cid:photo" alt="Offer"></a>', {'photo': '3'}),
                         [dict(image='part:3', alt='Offer', href=link)])

    def test_missing_picture_does_not_resurrect_hidden_or_unsupported_actions(self):
        for attrs in ('width="1"', 'height="2"', 'style="max-width:1px"', 'hidden',
                      'style="display:none"', 'class="preheader"', 'style="visibility:hidden"'):
            self.assertEqual(runs(f'<a href="https://example.test/"><img {attrs} src="cid:test" alt="TEST"></a>'), [])
        for href in ('file:///TEST', 'mailto:test@example.test', '/relative', 'https://user@example.test'):
            self.assertEqual(runs(f'<a href="{href}"><img src="cid:test" alt="TEST"></a>'), [])
        for attrs in ('src="file:///TEST" alt="TEST"', 'src="cid:missing"', 'src="cid:missing" alt="  "'):
            self.assertEqual(runs(f'<a href="https://example.test/"><img {attrs}></a>'), [])

    def test_email_style_resets_keep_inline_links_inline(self):
        html = """<table><tr><td style="background-color:white;padding:18px">
          <p>TEST see <a href="https://events.example.test/" style="background:transparent;border-radius:0">
          directions</a> here.</p></td></tr></table>"""
        self.assertEqual(reader_blocks(html, {}), [dict(kind='p', runs=[
            dict(text='TEST see '), dict(text='directions',href='https://events.example.test/'), dict(text=' here.')])])

    @patch('socket.socket', side_effect=AssertionError('TEST network disabled'))
    def test_mobile_pictures(self, _):
        html = """<table width="100%"><tr><td style="font-size:0">
          <a href="https://events.example.test/"><img src="CID:Hero%40test" width="100%" alt="TEST &amp; logo"
             style="max-width:600px;height:auto;display:block"></a>
          <img src="https://img.example.test/TEST.png" width="320" height="180">
          <img src="cid:missing"><img src="cid:bad"><img src="http://example.test/ignored">
          <img src="cid:Hero@test" style="height:1px"><img src="https://img.example.test/open" width="1">
          </td></tr></table>"""
        self.assertEqual(runs(html, {'Hero@test': '1.2', 'bad': 'invalid'}),
                         [dict(image='part:1.2', href='https://events.example.test/', width=600, alt='TEST & logo'),
                          dict(image='https://img.example.test/TEST.png', width=320, height=180, alt='')])

    def test_embedded_images(self):
        good = png(8, 4)
        for bad in (png(1, 1), png(9000, 4), png(8, 4, 262144), good[:-8], good.replace('png', 'jpeg'),
                    'data:image/png;base64,VEVTVA==', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/gif;base64,!'):
            self.assertEqual(runs(f'<img src="{bad}">'), [])
        self.assertEqual(runs(f'<img src="{good}" alt="TEST">'), [dict(image=good, alt='TEST')])
        self.assertEqual(reader_blocks(f'<img src="{png(8, 4, 190000)}">'*3, {}), [])

    def test_solid_color_raster_fixtures(self):
        # A 3x3 synthetic GIF and 8x8 black frames, including both WebP encodings.
        images = [
            'data:image/gif;base64,R0lGODlhAwADAIAAAAAAAP///ywAAAAAAwADAAACCARBEARBEEQBADs=',
            'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoIAAgAAgA0JaQAA3AA/vv9UAA=',
            'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA4AAAAvB8ABAAcQEf0PRET/Aw==',
            'data:image/jpeg;base64,/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYG'
            'BgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBA'
            'AAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAgACAMBIgACEQADEQD/2gAMAwEA'
            'AhEDEQA/AJ/AB//Z']
        for image in images:
            self.assertEqual(runs(f'<img src="{image}">'), [dict(image=image, alt='')])

    def test_hidden_and_untrusted_markup(self):
        html = """<script>ignored()</script><noscript>ignore</noscript><div hidden>ignore</div>
          <div style="DISPLAY:none !important"><p>hide</p></div><iframe>skip</iframe>
          <div style="overflow:hidden;max-height:0px">hide</div><svg><title>skip</title></svg>
          <p style="background:url(https://example.test/ignore)" onclick="ignored()">TEST</p>"""
        self.assertEqual(runs(html), [dict(text='TEST')])
        for url in ('relative', '//example.test', 'file:///x', 'javascript:ignored()', 'mailto:a@example.test',
                    'https://a@example.test/', 'https://example.test:99999/', 'https://exam ple.test',
                    'https://example.test/a&#10;b', 'https://[', 'https://example.test/' + 'x'*8192):
            self.assertEqual(runs(f'<a role="button" href="{url}">TEST</a>'), [dict(text='TEST')])

    def test_fallback(self):
        for fragment in ('', '  <br> <hr>  ', '<div>TEST</div><img src="broken', '<div>'*140 + 'TEST',
                         'a'*100001, '✓'*400000, '<p>TEST</p>'*2049, '<img src="cid:test">'*81,
                         '<b>TEST</b><i>TEST</i>'*2050):
            self.assertEqual(reader_blocks(fragment, {'test': '3'}), [])


if __name__ == '__main__':
    main()
