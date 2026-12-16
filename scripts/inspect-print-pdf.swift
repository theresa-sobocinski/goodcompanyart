import Foundation
import CoreGraphics

// Independent macOS CoreGraphics parsing; never rewrites or rasterizes artwork.
guard CommandLine.arguments.count == 2,
      let document = CGPDFDocument(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL),
      document.numberOfPages == 1, let page = document.page(at: 1) else {
    fatalError("Expected one valid PDF page")
}
func box(_ kind: CGPDFBox) -> [Double] {
    let rect = page.getBoxRect(kind)
    return [Double(rect.minX), Double(rect.minY), Double(rect.maxX), Double(rect.maxY)]
}
let media = page.getBoxRect(.mediaBox)
let result: [String: Any] = [
    "parser": "macOS CoreGraphics CGPDFDocument", "pages": document.numberOfPages,
    "mediaBox": box(.mediaBox), "bleedBox": box(.bleedBox), "trimBox": box(.trimBox),
    "rotation": page.rotationAngle,
    "inches": [Double(media.width / 72), Double(media.height / 72)],
    "pixelsAt300Ppi": [Double(media.width * 300 / 72), Double(media.height * 300 / 72)],
]
let bytes = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
print(String(data: bytes, encoding: .utf8)!)