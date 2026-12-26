import SwiftUI
import WidgetKit

@main
struct LiveActivityBundle: WidgetBundle {
    var body: some Widget {
        GameActivity()
    }
}

/// The game on the lock screen and in the Dynamic Island. The phone counts the clocks down by itself.
struct GameActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LiveAttributes.self) { context in
            LockScreen(game: context.state, stale: context.isStale)
                .activityBackgroundTint(Color.paper)
                .activitySystemActionForegroundColor(Color.ink)
        } dynamicIsland: { context in
            let game = context.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 8) {
                        Mark(side: game.side).frame(width: 16, height: 16)
                        Text(game.clock).font(.subheadline.weight(.semibold))
                    }
                    .padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Clock(game: game)
                        .font(.title2.weight(.heavy).width(.condensed))
                        .multilineTextAlignment(.trailing)
                        .padding(.trailing, 6)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 4) {
                        Words(game: game, stale: context.isStale)
                        Progress(game: game)
                    }
                    .padding(.horizontal, 6)
                }
            } compactLeading: {
                Mark(side: game.side).frame(width: 14, height: 14).padding(.leading, 4)
            } compactTrailing: {
                // System timer text asks for all the room there is, so it has to be told how much it needs.
                Clock(game: game)
                    .font(.body.weight(.bold).width(.condensed))
                    .multilineTextAlignment(.trailing)
                    .frame(width: game.endsAt.timeIntervalSince(game.startedAt) >= 3600 ? 56 : 42)
            } minimal: {
                Mark(side: game.side).frame(width: 14, height: 14)
            }
            .keylineTint(game.urgent ? Color.course : Color.hunter)
        }
    }
}

struct LockScreen: View {
    let game: LiveAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Mark(side: game.side).frame(width: 12, height: 12)
                        Text(game.side == "hunter" ? "Hunter" : game.side == "runner" ? "Runner" : "Watching")
                            .font(.subheadline.weight(.semibold))
                    }
                    Words(game: game, stale: stale)
                }
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(game.pausedAt == nil ? game.clock : "Paused").font(.subheadline)
                    Clock(game: game)
                        .font(.system(size: 34, weight: .heavy).width(.condensed))
                        .multilineTextAlignment(.trailing)
                    if let ping = game.pingAt, game.pausedAt == nil, ping > Date() {
                        HStack(spacing: 4) {
                            Text("Ping")
                            Text(timerInterval: min(game.startedAt, ping)...ping, countsDown: true).frame(width: 44)
                        }
                        .font(.subheadline)
                        .multilineTextAlignment(.trailing)
                    }
                }
                .monospacedDigit()
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: 112)
            }
            Progress(game: game)
        }
        .padding(16)
        .foregroundStyle(Color.ink)
    }
}

/// Hunters are squares and runners are discs, as they are on the map.
struct Mark: View {
    let side: String

    var body: some View {
        switch side {
        case "hunter": Rectangle().fill(Color.hunter)
        case "runner": Circle().fill(Color.ink)
        default: Circle().strokeBorder(Color.secondary, lineWidth: 2)
        }
    }
}

struct Words: View {
    let game: LiveAttributes.ContentState
    let stale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(game.title)
                .font(.title2.weight(.heavy).width(.condensed))
                .foregroundStyle(game.urgent ? Color.course : Color.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Text(stale ? "Open Skiddadle to catch up" : game.detail)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Counts down by itself, and stands still while the game is paused.
struct Clock: View {
    let game: LiveAttributes.ContentState

    var body: some View {
        Text(timerInterval: game.span, pauseTime: game.pausedAt, countsDown: true, showsHours: true)
            .monospacedDigit()
            .lineLimit(1)
    }
}

struct Progress: View {
    let game: LiveAttributes.ContentState

    var body: some View {
        Group {
            if let paused = game.pausedAt {
                ProgressView(value: min(1, max(0, paused.timeIntervalSince(game.startedAt) / max(1, game.endsAt.timeIntervalSince(game.startedAt)))))
            } else {
                ProgressView(timerInterval: game.span, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
            }
        }
        .progressViewStyle(.linear)
        .tint(game.urgent ? Color.course : game.side == "hunter" ? Color.hunter : Color.ink)
    }
}

extension LiveAttributes.ContentState {
    /// A range that runs backwards would crash, and clocks can disagree.
    var span: ClosedRange<Date> { min(startedAt, endsAt)...endsAt }
}

extension Color {
    static let hunter = Color(red: 1, green: 0.353, blue: 0.122)
    static let course = Color(light: UIColor(red: 0.769, green: 0, blue: 0.478, alpha: 1), dark: UIColor(red: 1, green: 0.361, blue: 0.737, alpha: 1))
    static let ink = Color(light: UIColor(white: 0.067, alpha: 1), dark: .white)
    static let paper = Color(light: .white, dark: UIColor(white: 0.055, alpha: 1))

    private init(light: UIColor, dark: UIColor) {
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }
}
