# JavaScript's `String#localeCompare` with no locale, which the TypeScript app
# sorts names and ids with: ICU root collation. Ruby's `String#<=>` is byte
# order, which disagrees on punctuation (`_` sorts before `-` in ICU) and on
# case (`a` < `B` < `b` in ICU). Same outputs means sorting the same way, so
# every port of a `localeCompare` goes through here.
#
# ASCII only, which is what ids, logins and repository names are: CLDR's root
# order for punctuation and symbols, then digits, then letters case-folded,
# with lowercase first as the tertiary tiebreak. An accented Latin letter
# takes its base letter's weight (`é` sorts with `e`), and sorts after it on a
# tie. Anything else sorts after ASCII by code point.
module LocaleCompare
  ORDER = "\t\n\v\f\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz"
  PRIMARY = ORDER.each_char.with_index.to_h
  ORDER.upcase.each_char.with_index { |c, i| PRIMARY[c] ||= i if c.match?(/[A-Z]/) }

  # The ASCII the order names, and each one's primary weight as one character,
  # so `primary` builds its string with `tr` instead of an array.
  KEYED = (ORDER + ORDER.upcase.delete("^A-Z")).gsub(/[\\^-]/) { |c| "\\#{c}" }
  WEIGHTS = (ORDER + ORDER.upcase.delete("^A-Z")).each_char.map { |c| (PRIMARY[c] + 1).chr }.join.gsub(/[\\^-]/) { |c| "\\#{c}" }

  module_function

  def compare(a, b)
    primary = key(a) <=> key(b)
    return primary unless primary.zero?
    accents = a.count("^\u0000-\u007F") <=> b.count("^\u0000-\u007F")
    return accents unless accents.zero?
    # Tertiary: lowercase before uppercase at the first case difference.
    a.each_char.zip(b.each_char).each do |x, y|
      next if x == y || x.nil? || y.nil?
      return x.match?(/[a-z]/) ? -1 : 1 if x.downcase == y.downcase
    end
    0
  end

  # Sorts a long list as `sort { compare(by(a), by(b)) }` would, after
  # `rank`: each string's primary weights are built once, as one string, and
  # only the rare primary ties (`a-b` and `A-b`) go through `compare`. A tie
  # `compare` cannot break keeps input order, as `StableSort` does.
  def sort(items, rank: ->(_) { 0 }, &by)
    items.each_with_index.group_by { |item, _| rank.call(item) }.sort_by(&:first).flat_map do |_, group|
      group.map { |item, at| [ primary(by.call(item)), at, item ] }
           .sort_by(&:first)
           .chunk_while { |x, y| x[0] == y[0] }
           .flat_map { |run| run.size == 1 ? run : run.sort { |x, y| compare(by.call(x[2]), by.call(y[2])).nonzero? || x[1] <=> y[1] } }
           .map(&:last)
    end
  end

  # Process-wide, because building every story id's key costs ~180 ms and
  # `/backlog` sorts all of them on each request; ids rarely change, and the
  # cap bounds a long-running process. A Concurrent::Map, as Puma's threads
  # share it.
  PRIMARY_CACHE = Concurrent::Map.new
  PRIMARY_CACHE_LIMIT = 200_000

  # `key` as a string, whose `<=>` is the arrays'.
  def primary(s)
    PRIMARY_CACHE.clear if PRIMARY_CACHE.size >= PRIMARY_CACHE_LIMIT
    PRIMARY_CACHE.compute_if_absent(s) do
      (s.count(KEYED) == s.size ? s.tr(KEYED, WEIGHTS) : key(s).map { |w| weight_char(w) }.join).freeze
    end
  end

  # A weight as characters whose code point order is the weights' order, and
  # UTF-8's byte order is code point order. Up to 0xCFFF: one character. Above
  # (`1000 + ord` reaches 0x1103E7): a lead in U+E000-U+E110, above every
  # single, then the low 12 bits in U+0100-U+10FF. Neither touches the
  # surrogates, which `chr` refuses.
  def weight_char(w)
    w < 0xCFFF ? (w + 1).chr(Encoding::UTF_8) : (0xE000 + (w >> 12)).chr(Encoding::UTF_8) + (0x100 + (w & 0xFFF)).chr(Encoding::UTF_8)
  end

  def key(s)
    s.each_char.map { |c| PRIMARY.fetch(c) { PRIMARY.fetch(c.unicode_normalize(:nfd)[0]) { 1000 + c.ord } } }
  end
end
