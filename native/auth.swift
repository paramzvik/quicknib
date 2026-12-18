import LocalAuthentication
import Foundation

// Usage: auth [reason]. Asks for Touch ID, or the Mac login password when
// Touch ID is unavailable or declined (.deviceOwnerAuthentication).
// Exit codes: 0 = authenticated, 1 = cancelled/failed, 2 = no auth available.
// The reason on stderr is for logs only; it never contains secrets.

let reason = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "unlock your notes"

let context = LAContext()
var policyError: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &policyError) else {
    FileHandle.standardError.write("unavailable: \(policyError?.localizedDescription ?? "unknown")\n".data(using: .utf8)!)
    exit(2)
}

let semaphore = DispatchSemaphore(value: 0)
var succeeded = false
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, error in
    succeeded = ok
    if let error = error {
        FileHandle.standardError.write("\(error.localizedDescription)\n".data(using: .utf8)!)
    }
    semaphore.signal()
}
semaphore.wait()
exit(succeeded ? 0 : 1)
