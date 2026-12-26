/// Runs of anything but JavaScript's `\s`. The synced editor counts on every
/// keystroke, so it walks scalars rather than splitting into `Character`s
/// (grapheme breaking, plus an array of every word just to count it).
public func plainTextWordCount(_ text: String) -> Int {
  var count = 0
  var inWord = false
  for scalar in text.unicodeScalars {
    if isJavaScriptWhitespace(scalar) {
      inWord = false
    } else if !inWord {
      inWord = true
      count += 1
    }
  }
  return count
}

/// ECMAScript `\s`: WhiteSpace plus LineTerminator. Not Unicode's
/// White_Space: JS adds U+FEFF and leaves out U+0085.
private func isJavaScriptWhitespace(_ scalar: Unicode.Scalar) -> Bool {
  switch scalar.value {
  case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
    true
  default:
    false
  }
}
