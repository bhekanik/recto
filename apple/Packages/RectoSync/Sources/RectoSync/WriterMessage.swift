import ConvexMobile
import Foundation

/// What to tell the writer when something fails.
///
/// Recto's own errors carry words for the writer in `errorDescription`, and so
/// do the system's file and network errors. A server error without a code, the
/// Convex client's errors and the database's errors hold only technical text:
/// they belong in the log, and the writer sees `fallback`.
public func writerMessage(_ error: any Error, otherwise fallback: String) -> String {
  switch error {
  case let call as RemoteCallError: call.code == nil ? fallback : call.message
  case is ClientError: fallback
  case is CocoaError, is URLError: error.localizedDescription
  case let known as any LocalizedError: known.errorDescription ?? fallback
  default: fallback
  }
}
