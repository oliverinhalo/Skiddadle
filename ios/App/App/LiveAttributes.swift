import ActivityKit
import Foundation

/// What the Live Activity shows. The app fills it in and the LiveActivity extension draws it, so both are built with this file.
/// It says the same as `LiveView` in src/client/platform.ts.
@available(iOS 16.2, *)
struct LiveAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var side: String
        var title: String
        var detail: String
        var clock: String
        var startedAt: Date
        var endsAt: Date
        var pingAt: Date?
        var pausedAt: Date?
        var urgent: Bool
    }
}
