import Foundation

/// Parse into a small data model without a browser, script execution, CSS
/// rendering, form submission, networking or entity substitution.
struct MessageHTML {
    typealias Record = [String: Any]
    private struct Style {
        var bold = false, italic = false, action = false, container = false
        var href: String?
        var kind = "p"
    }
    private static let ignored: Set<String> = [
        "head","title","script","style","template","noscript","iframe","object","embed",
        "svg","math","canvas","audio","video","select","textarea","option","applet","map"
    ]
    private static let flow = Set("p address article aside body center div dl dt dd figure figcaption footer header main nav section table caption tbody thead tfoot tr td th ul ol br li pre blockquote h1 h2 h3 h4 h5 h6".split(separator: " ").map(String.init))
    private static let kinds = ["li":"li","blockquote":"quote","pre":"pre","h1":"h1","h2":"h2","h3":"h3","h4":"h3","h5":"h3","h6":"h3"]
    private var visited = 0, total = 0, links = 0, pictures = 0, runs = 0
    private var blocks = [Record](), line = [Record](), lines = [String]()
    private var kind = "p"
    private let cids: [String:String]

    static func read(_ source: String, cids: [String:String]) -> (blocks: [Record], text: String) {
        var model = MessageHTML(cids: cids)
        let size = source.utf8.count
        guard (1...1_048_576).contains(size) else { return ([], "") }
        let options = HTML_PARSE_NONET.rawValue | HTML_PARSE_NOERROR.rawValue |
                      HTML_PARSE_NOWARNING.rawValue | HTML_PARSE_NODEFDTD.rawValue
        guard let doc = source.withCString({ htmlReadMemory($0, Int32(size), nil, "UTF-8", Int32(options)) })
        else { return ([], "") }
        defer { xmlFreeDoc(doc) }
        guard let root = xmlDocGetRootElement(doc) else { return ([], "") }
        model.walk(root, Style(), 0)
        model.flush()
        return (model.blocks, model.lines.joined(separator: "\n"))
    }

    private mutating func flush() {
        if !line.isEmpty, blocks.count < 2048 {
            blocks.append(["kind": kind, "runs": line])
            lines.append(line.compactMap { ($0["text"] ?? $0["alt"]) as? String }.joined())
        }
        line.removeAll(keepingCapacity: true)
    }

    private mutating func append(_ value: Record, style: Style) {
        guard runs < 4096, blocks.count < 2048 else { return }
        var item = value
        if let href = style.href, links + href.utf8.count <= 512_000 {
            links += href.utf8.count
            item["href"] = href
            if style.action { item["button"] = true }
        }
        if style.bold { item["bold"] = true }
        if style.italic { item["italic"] = true }
        runs += 1
        kind = style.kind
        line.append(item)
    }

    private func valid(_ raw: String, image: Bool = false) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf8.count <= 8192,
              text.rangeOfCharacter(from: MIMEText.controls.union(.whitespaces).union(CharacterSet(charactersIn: "\\<>\"`"))) == nil,
              let parts = URLComponents(string: text),
              let scheme = parts.scheme?.lowercased(), scheme == "https" || (!image && scheme == "http"),
              let host = parts.host, !host.isEmpty, parts.user == nil && parts.password == nil,
              (1...65535).contains(parts.port ?? 443) else { return nil }
        return text
    }

    private mutating func walk(_ start: xmlNodePtr?, _ inherited: Style, _ depth: Int) {
        guard depth < 80 else { return }
        var node = start
        while let current = node, visited < 24000, total < 340000, runs < 4096, blocks.count < 2048 {
            visited += 1
            node = current.pointee.next
            if current.pointee.type == XML_TEXT_NODE, let text = current.pointee.content {
                let raw = String(cString: text)
                let clean = raw.unicodeScalars.filter { !MIMEText.directions.contains($0) }
                let readable = String(String.UnicodeScalarView(clean))
                var value = readable
                if inherited.kind != "pre" {
                    value = readable.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                    if !line.isEmpty && readable.first?.isWhitespace == true { value = " " + value }
                    if !value.isEmpty && readable.last?.isWhitespace == true { value += " " }
                }
                guard !value.isEmpty else { continue }
                let piece = String(value.unicodeScalars.prefix(340000 - total))
                total += piece.unicodeScalars.count
                append(["text":piece], style: inherited)
                continue
            }
            guard current.pointee.type == XML_ELEMENT_NODE, let key = current.pointee.name else { continue }
            let name = String(cString: key).lowercased()
            guard !Self.ignored.contains(name) else { continue }
            func attribute(_ name: String) -> String? {
                let bytes = Array(name.utf8) + [0]
                guard let value = xmlGetProp(current, bytes) else { return nil }
                defer { xmlFree(value) }
                let text = String(cString: value)
                return text.utf8.count <= 8192 ? text : nil
            }
            let css = (attribute("style") ?? "").lowercased().filter { !$0.isWhitespace }
            guard attribute("hidden") == nil, attribute("aria-hidden")?.lowercased() != "true",
                  !["display:none","visibility:hidden","mso-hide:all","max-height:0;","font-size:0px;line-height:0px;"].contains(where: css.contains)
            else { continue }
            let breakLine = Self.flow.contains(name) && !inherited.action
            if breakLine { flush() }
            if name == "hr" {
                flush()
                blocks.append(["kind":"rule", "runs":[Record]()])
                continue
            }
            var style = inherited
            style.bold = style.bold || ["b","strong"].contains(name) || css.contains("font-weight:bold")
            style.italic = style.italic || ["em","i"].contains(name)
            style.kind = Self.kinds[name] ?? style.kind
            let classes = (attribute("class") ?? "").lowercased()
            let filled = attribute("bgcolor") != nil || css.contains("background")
            let button = attribute("role") == "button" || classes.contains("button") ||
                         classes.split(whereSeparator: \.isWhitespace).contains(where: { ["btn","cta"].contains($0) }) ||
                         (filled && (css.contains("padding") || css.contains("border-radius")))
            if name == "a" {
                style.href = valid(attribute("href") ?? "")
                style.action = style.href != nil && (button || inherited.container)
                if style.action { flush() }
            }
            style.container = button || (inherited.container && ["span","b","center","strong"].contains(name))
            if name == "img" {
                let width = Int(attribute("width") ?? "") ?? 0
                let height = Int(attribute("height") ?? "") ?? 0
                guard pictures < 80, !(1...2).contains(width), !(1...2).contains(height) else { continue }
                let raw = attribute("src") ?? ""
                let alt = MIMEText.singleLine(attribute("alt") ?? attribute("title") ?? "", limit: 512)
                var image: String?
                if raw.lowercased().hasPrefix("cid:") {
                    let cid = String(raw.dropFirst(4)).removingPercentEncoding ?? ""
                    if let key = cids[cid.trimmingCharacters(in: CharacterSet(charactersIn: "<>"))] {
                        image = "part:" + key
                    }
                } else {
                    image = valid(raw.hasPrefix("//") ? "https:" + raw : raw, image: true)
                }
                if let image {
                    pictures += 1
                    var item: Record = ["image":image,"alt":alt]
                    if (3...8192).contains(width) { item["width"] = width }
                    append(item, style: style)
                } else if !alt.isEmpty {
                    style.action = style.href != nil
                    append(["text":alt], style: style)
                }
            } else {
                let before = runs
                walk(current.pointee.children, style, depth + 1)
                if name == "a", style.href != nil, runs == before,
                   let label = attribute("aria-label") ?? attribute("title"), !label.isEmpty {
                    append(["text":MIMEText.singleLine(label,limit:512)], style: style)
                }
            }
            if breakLine || (name == "a" && style.action) { flush() }
        }
    }
}
