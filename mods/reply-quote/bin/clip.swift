// clip swap <state file> <text>  keep everything on the clipboard in the file, then put the text there
// clip restore <state file>      put it back, unless something else was copied meanwhile; deletes the file
// Build: swiftc -O -o clip clip.swift
import AppKit
let pb = NSPasteboard.general
let a = CommandLine.arguments
guard a.count >= 3 else { exit(2) }
let file = URL(fileURLWithPath: a[2])
switch a[1] {
case "swap":
  guard a.count == 4 else { exit(2) }
  let text = a[3]
  let folder = file.deletingLastPathComponent()
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  let items = (pb.pasteboardItems ?? []).map { i in
    Dictionary(i.types.compactMap { t in i.data(forType: t).map { (t.rawValue, $0) } }, uniquingKeysWith: { x, _ in x }) }
  pb.clearContents()
  let item = NSPasteboardItem()
  item.setString(text, forType: .string)
  item.setString("", forType: .init("org.nspasteboard.TransientType")) // clipboard managers skip it
  guard pb.writeObjects([item]) else { exit(1) }
  let state: [String: Any] = ["count": pb.changeCount, "items": items]
  let data = try PropertyListSerialization.data(fromPropertyList: state, format: .binary, options: 0)
  guard FileManager.default.createFile(atPath: file.path, contents: data, attributes: [.posixPermissions: 0o600]) else { exit(1) }
case "restore":
  let state = try PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil) as! [String: Any]
  try? FileManager.default.removeItem(at: file)
  guard pb.changeCount == state["count"] as! Int else { exit(0) }
  pb.clearContents()
  let items = state["items"] as! [[String: Data]]
  if !items.isEmpty { pb.writeObjects(items.map { d in let i = NSPasteboardItem(); for (k, v) in d { i.setData(v, forType: .init(k)) }; return i }) }
default: exit(2)
}
