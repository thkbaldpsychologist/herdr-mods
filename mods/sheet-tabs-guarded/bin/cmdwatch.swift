// cmdwatch: long-poll helper for the "hold ⌘ to show shortcuts" hints.
// Usage: cmdwatch <shown 0|1> [hold-ms]
// Blocks until the hint state differs from <shown>, prints the new state ("0"/"1") and exits.
// Shows ("1") once ⌘ has been held for hold-ms with no other key pressed meanwhile (so ⌘C, ⌘T
// and other quick chords never flash the hints); hides ("0") the moment ⌘ is released.
// Reads the global modifier state only: no Accessibility or Input Monitoring permission needed.
import CoreGraphics
import Foundation

let args = CommandLine.arguments
let shown = args.count > 1 && args[1] == "1"
let holdMs = args.count > 2 ? (Double(args[2]) ?? 350) : 350
let started = Date()
var downAt: Date? = nil

func commandDown() -> Bool {
  CGEventSource.flagsState(.combinedSessionState).contains(.maskCommand)
}

func report(_ value: Bool) -> Never {
  print(value ? "1" : "0")
  exit(0)
}

while true {
  let now = Date()
  if commandDown() {
    if downAt == nil { downAt = now }
    if !shown {
      let held = now.timeIntervalSince(downAt!)
      // A key pressed after ⌘ went down means a chord, not a look.
      let sinceKey = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown)
      if sinceKey < held { downAt = now.addingTimeInterval(-sinceKey) }
      else if held * 1000 >= holdMs { report(true) }
    }
  } else {
    downAt = nil
    if shown { report(false) }
  }
  // Exit now and then so a reloaded mod never leaves an old helper behind for long.
  if now.timeIntervalSince(started) > 240 { report(shown) }
  usleep(downAt == nil ? 40_000 : 15_000)
}
