import Vision
import AppKit

// Usage: ocr <path-to-image>. Prints recognized text (UTF-8) to stdout, one
// line per recognized text observation, in Vision's top-candidate order.
// Exits non-zero with an error on stderr if the image can't be read/recognized.

guard CommandLine.arguments.count > 1 else {
    FileHandle.standardError.write("usage: ocr <image-path>\n".data(using: .utf8)!)
    exit(1)
}

let path = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: path),
      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("could not load image at \(path)\n".data(using: .utf8)!)
    exit(1)
}

let semaphore = DispatchSemaphore(value: 0)
var recognizedLines: [String] = []
var recognitionError: Error?

let request = VNRecognizeTextRequest { request, error in
    if let error = error {
        recognitionError = error
    } else if let observations = request.results as? [VNRecognizedTextObservation] {
        recognizedLines = observations.compactMap { $0.topCandidates(1).first?.string }
    }
    semaphore.signal()
}
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    recognitionError = error
}
semaphore.wait()

if let error = recognitionError {
    FileHandle.standardError.write("\(error.localizedDescription)\n".data(using: .utf8)!)
    exit(1)
}

print(recognizedLines.joined(separator: "\n"))
