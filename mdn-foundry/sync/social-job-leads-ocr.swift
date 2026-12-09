import AppKit
import Foundation
import Vision

// Batch macOS Vision OCR helper for social job lead carousel images.
// Usage: swift social-job-leads-ocr.swift <image1> [<image2> ...]
// Outputs JSON: {"results":[{"path":"...","text":"...","lineCount":N,"error":null}]}

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: swift social-job-leads-ocr.swift <image1> [<image2> ...]\n", stderr)
    exit(64)
}

struct OcrItemResult: Encodable {
    let path: String
    let text: String
    let lineCount: Int
    let error: String?
}

struct OcrBatchOutput: Encodable {
    let results: [OcrItemResult]
}

var results: [OcrItemResult] = []

for filePath in CommandLine.arguments.dropFirst() {
    let url = URL(fileURLWithPath: filePath)
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = true

    do {
        let handler = VNImageRequestHandler(url: url, options: [:])
        try handler.perform([request])
        var lines: [String] = []
        for observation in request.results ?? [] {
            if let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.25 {
                let cleaned = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    lines.append(cleaned)
                }
            }
        }
        results.append(OcrItemResult(
            path: filePath,
            text: lines.joined(separator: "\n"),
            lineCount: lines.count,
            error: nil
        ))
    } catch {
        results.append(OcrItemResult(
            path: filePath,
            text: "",
            lineCount: 0,
            error: String(describing: error)
        ))
    }
}

let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
if let data = try? encoder.encode(OcrBatchOutput(results: results)),
   let json = String(data: data, encoding: .utf8) {
    print(json)
} else {
    fputs("Failed to encode OCR JSON output\n", stderr)
    exit(70)
}
