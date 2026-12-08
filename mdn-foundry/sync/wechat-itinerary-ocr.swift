import AppKit
import Vision
guard CommandLine.arguments.count == 2 else { exit(64) }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
do {
    try VNImageRequestHandler(url: url).perform([request])
    for observation in request.results ?? [] {
        if let candidate = observation.topCandidates(1).first, candidate.confidence >= 0.5 {
            print(candidate.string)
        }
    }
} catch {
    exit(66)
}
