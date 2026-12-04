#!/usr/bin/env swift
// Exports every SF Symbol the app uses as pure-vector SVGs for the design guide
// (docs/brand/assets/symbols/<name>-{light,dark}.svg), so §04 Iconography
// stays sharp at any zoom.
//
// Why it works this way: macOS has no public "symbol name → outline" API, and
// SwiftUI/AppKit PDF output rasterizes the cut-outs in symbols like bell.slash.
// The SF Symbols app ships the symbols as a font, though, with glyphs named by
// code point only. So each symbol is drawn by the system, then matched by shape
// against the font's glyphs; the winner's outline is written as an SVG path.
// A match that isn't clearly better than the runner-up stops the export.
//
// Requires: the SF Symbols app in /Applications.
// Run from the repo root:  swift scripts/export-symbol-svgs.swift
//
// Keep the list in sync with the symbols in the app and §04 of the guide.
import AppKit
import CoreText

let symbols = [
    "arrow.clockwise", "arrow.counterclockwise", "arrow.left", "arrow.right",
    "arrow.triangle.2.circlepath", "arrow.up.forward.square", "arrow.up.right",
    "arrow.up.right.square", "bell", "bell.slash", "chart.bar.doc.horizontal",
    "checkmark", "checkmark.circle.fill", "checkmark.square", "chevron.down",
    "chevron.left", "chevron.left.forwardslash.chevron.right", "chevron.right",
    "circle.circle", "circle.grid.2x2", "clock.arrow.circlepath", "command",
    "cup.and.saucer", "doc.on.doc", "dollarsign.circle", "exclamationmark",
    "exclamationmark.triangle", "exclamationmark.triangle.fill",
    "gauge.with.dots.needle.33percent", "gearshape", "info.circle", "key.fill",
    "ladybug", "link.badge.plus", "lock.shield", "menubar.rectangle", "minus",
    "percent", "person.circle", "pin", "pin.fill", "plus", "plus.circle", "power",
    "puzzlepiece.extension", "questionmark.square", "rectangle.3.group", "safari",
    "sparkle.magnifyingglass", "sparkles", "square.and.arrow.up", "square.grid.2x2",
    "star", "terminal", "textformat.size", "theatermasks", "trash", "xmark",
]

let pointSize: CGFloat = 22   // the app's typical symbol size
let box: CGFloat = 32         // the guide's display frame
let outDir = URL(fileURLWithPath: "docs/brand/assets/symbols", isDirectory: true)
let fontURL = URL(fileURLWithPath: "/Applications/SF Symbols.app/Contents/Resources/Fonts/SFSymbolsFallback.otf")

guard FileManager.default.fileExists(atPath: fontURL.path),
      let faces = CTFontManagerCreateFontDescriptorsFromURL(fontURL as CFURL) as? [CTFontDescriptor],
      let regular = faces.first(where: {
          (CTFontDescriptorCopyAttribute($0, kCTFontNameAttribute) as? String)?.hasSuffix("-Regular") == true
      }) else {
    print("SF Symbols app not found in /Applications"); exit(1)
}
try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

// MARK: Shape matching (128×128 grayscale silhouettes, each fitted to its own bounds)

let grid = 128
func silhouette(_ draw: (CGContext) -> Void) -> [UInt8] {
    var buf = [UInt8](repeating: 0, count: grid * grid)
    buf.withUnsafeMutableBytes { raw in
        guard let ctx = CGContext(data: raw.baseAddress, width: grid, height: grid, bitsPerComponent: 8,
                                  bytesPerRow: grid, space: CGColorSpaceCreateDeviceGray(),
                                  bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
        ctx.setFillColor(gray: 1, alpha: 1)
        draw(ctx)
    }
    return buf
}
func fit(_ r: CGRect) -> CGAffineTransform {
    let inner = CGFloat(grid - 4), s = inner / max(r.width, r.height)
    return CGAffineTransform(translationX: 2 + (inner - r.width * s) / 2, y: 2 + (inner - r.height * s) / 2)
        .scaledBy(x: s, y: s).translatedBy(x: -r.minX, y: -r.minY)
}

let matchFont = CTFontCreateWithFontDescriptor(regular, 100, nil)
var candidates: [(glyph: CGGlyph, bits: [UInt8])] = []
for g in 0..<CTFontGetGlyphCount(matchFont) {
    let glyph = CGGlyph(g)
    // ".medium" = the default symbol scale; other names are other scales or non-symbols.
    guard let name = CTFontCopyNameForGlyph(matchFont, glyph) as String?,
          name.hasPrefix("uni"), name.hasSuffix(".medium"),
          let path = CTFontCreatePathForGlyph(matchFont, glyph, nil), !path.boundingBox.isEmpty else { continue }
    candidates.append((glyph, silhouette { $0.concatenate(fit(path.boundingBox)); $0.addPath(path); $0.fillPath() }))
}

func systemSilhouette(_ name: String) -> [UInt8]? {
    guard let image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: 100, weight: .regular)),
          let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(image.size.width * 2),
                                     pixelsHigh: Int(image.size.height * 2), bitsPerSample: 8, samplesPerPixel: 4,
                                     hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                     bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    image.draw(in: NSRect(x: 0, y: 0, width: rep.pixelsWide, height: rep.pixelsHigh))
    NSGraphicsContext.restoreGraphicsState()
    var minX = rep.pixelsWide, minY = rep.pixelsHigh, maxX = 0, maxY = 0
    for y in 0..<rep.pixelsHigh {
        for x in 0..<rep.pixelsWide where (rep.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.5 {
            minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
        }
    }
    guard let cg = rep.cgImage else { return nil }
    let full = CGRect(x: 0, y: 0, width: cg.width, height: cg.height)
    let bounds = CGRect(x: minX, y: rep.pixelsHigh - 1 - maxY, width: maxX - minX + 1, height: maxY - minY + 1)
    return silhouette { $0.concatenate(fit(bounds)); $0.clip(to: full, mask: cg); $0.fill(full) }
}

// MARK: SVG output

func svgPath(_ path: CGPath, flipHeight h: CGFloat) -> String {
    var d = ""
    func p(_ pt: CGPoint) -> String { String(format: "%.3f %.3f", pt.x, h - pt.y) }
    path.applyWithBlock { el in
        let pts = el.pointee.points
        switch el.pointee.type {
        case .moveToPoint: d += "M\(p(pts[0]))"
        case .addLineToPoint: d += "L\(p(pts[0]))"
        case .addQuadCurveToPoint: d += "Q\(p(pts[0])) \(p(pts[1]))"
        case .addCurveToPoint: d += "C\(p(pts[0])) \(p(pts[1])) \(p(pts[2]))"
        case .closeSubpath: d += "Z"
        @unknown default: break
        }
    }
    return d
}

let drawFont = CTFontCreateWithFontDescriptor(regular, pointSize, nil)
var failures: [String] = []
for name in symbols {
    guard let reference = systemSilhouette(name) else { failures.append("\(name): not a system symbol"); continue }
    func distance(_ a: [UInt8], _ b: [UInt8]) -> Int { zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) } }
    let ranked = candidates.map { ($0, distance($0.bits, reference)) }.sorted { $0.1 < $1.1 }
    guard let best = ranked.first else { continue }
    // The font repeats some outlines (aliases, near-identical variants). Compare
    // the winner against the first candidate that actually looks different.
    let runnerUp = ranked.dropFirst().first { distance($0.0.bits, best.0.bits) > best.1 / 10 }
    guard let runnerUp, Double(best.1) < Double(runnerUp.1) * 0.9,
          let outline = CTFontCreatePathForGlyph(drawFont, best.0.glyph, nil) else {
        failures.append("\(name): no clear match"); continue
    }
    // Natural 22pt size, centered in the 32pt box.
    let b = outline.boundingBox
    var center = CGAffineTransform(translationX: (box - b.width) / 2 - b.minX, y: (box - b.height) / 2 - b.minY)
    guard let placed = outline.copy(using: &center) else { continue }
    let d = svgPath(placed, flipHeight: box)
    for (suffix, fill) in [("light", "#000"), ("dark", "#fff")] {
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="\(Int(box))" height="\(Int(box))" viewBox="0 0 \(Int(box)) \(Int(box))"><path fill="\(fill)" d="\(d)"/></svg>

        """
        try svg.write(to: outDir.appendingPathComponent("\(name)-\(suffix).svg"), atomically: true, encoding: .utf8)
    }
}

if failures.isEmpty {
    print("Exported \(symbols.count * 2) SVGs to \(outDir.path)")
} else {
    print("Failed:\n" + failures.joined(separator: "\n")); exit(1)
}
