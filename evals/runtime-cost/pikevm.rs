// Linear-time Thompson NFA / PikeVM regex engine (std-only, zero external crates, zero unsafe).
// Mirrors ECMAScript non-/u RegExp leftmost-first semantics (`|`, `(...)`, `(?:...)`, `[...]`,
// `\d\D\s\S\w\W`, `.`, `^`, `$`, greedy & lazy `? * + {m,n}`, case-insensitive UTF-8 matching)
// with guaranteed O(N * |states|) execution and zero backtracking explosion.

const SH_D: u8 = 1 << 0;
const SH_NOT_D: u8 = 1 << 1;
const SH_S: u8 = 1 << 2;
const SH_NOT_S: u8 = 1 << 3;
const SH_W: u8 = 1 << 4;
const SH_NOT_W: u8 = 1 << 5;
const MAX_REPEAT_EXPAND: usize = 1000;

#[inline]
fn is_js_whitespace(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{000B}' | '\u{000C}' | '\u{00A0}' | '\u{1680}'
        | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

#[inline]
fn is_js_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

#[inline]
fn is_js_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

#[inline]
pub fn fold_char_icase(c: char) -> char {
    if c.is_ascii() {
        return c.to_ascii_lowercase();
    }
    if ('\u{3000}'..='\u{9FFF}').contains(&c) || ('\u{FF00}'..='\u{FF20}').contains(&c) {
        return c;
    }
    let mut lower = c.to_lowercase();
    let first = lower.next().unwrap_or(c);
    if lower.next().is_none() {
        first
    } else {
        c
    }
}

#[derive(Clone, Debug)]
struct CharClass {
    negated: bool,
    ranges: Vec<(char, char)>,
    shorthands: u8,
    ignore_case: bool,
}

impl CharClass {
    fn new(negated: bool, ignore_case: bool) -> Self {
        Self { negated, ranges: Vec::new(), shorthands: 0, ignore_case }
    }

    fn push_single(&mut self, c: char) {
        let fc = if self.ignore_case { fold_char_icase(c) } else { c };
        self.push_raw_range(fc, fc);
    }

    fn push_range(&mut self, lo: char, hi: char) {
        if !self.ignore_case || (hi as u32).saturating_sub(lo as u32) > 256 {
            self.push_raw_range(lo, hi);
            return;
        }
        for cp in (lo as u32)..=(hi as u32) {
            if let Some(ch) = char::from_u32(cp) {
                let fc = fold_char_icase(ch);
                self.push_raw_range(fc, fc);
            }
        }
    }

    fn push_raw_range(&mut self, lo: char, hi: char) {
        if let Some(last) = self.ranges.last_mut() {
            if lo >= last.0 && lo <= last.1 {
                if hi > last.1 { last.1 = hi; }
                return;
            }
            if (last.1 as u32).saturating_add(1) == (lo as u32) {
                last.1 = hi;
                return;
            }
        }
        self.ranges.push((lo, hi));
    }

    fn normalize(&mut self) {
        if self.ranges.len() <= 1 { return; }
        self.ranges.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.cmp(&b.1)));
        let mut merged: Vec<(char, char)> = Vec::with_capacity(self.ranges.len());
        for (lo, hi) in self.ranges.drain(..) {
            if let Some(prev) = merged.last_mut() {
                if (lo as u32) <= (prev.1 as u32).saturating_add(1) {
                    if hi > prev.1 { prev.1 = hi; }
                    continue;
                }
            }
            merged.push((lo, hi));
        }
        self.ranges = merged;
    }

    #[inline]
    fn matches(&self, raw_ch: char) -> bool {
        let ch = if self.ignore_case { fold_char_icase(raw_ch) } else { raw_ch };
        let mut hit = false;
        if self.shorthands != 0 {
            if (self.shorthands & SH_D) != 0 && ch.is_ascii_digit() { hit = true; }
            else if (self.shorthands & SH_NOT_D) != 0 && !ch.is_ascii_digit() { hit = true; }
            else if (self.shorthands & SH_S) != 0 && is_js_whitespace(ch) { hit = true; }
            else if (self.shorthands & SH_NOT_S) != 0 && !is_js_whitespace(ch) { hit = true; }
            else if (self.shorthands & SH_W) != 0 && is_js_word(ch) { hit = true; }
            else if (self.shorthands & SH_NOT_W) != 0 && !is_js_word(ch) { hit = true; }
        }
        if !hit {
            for &(lo, hi) in &self.ranges {
                if ch < lo { break; }
                if ch <= hi { hit = true; break; }
            }
        }
        if self.negated { !hit } else { hit }
    }
}

#[derive(Clone, Debug)]
enum Ast {
    Empty,
    Literal(char),
    AnyNoNewline,
    AssertStart,
    AssertEnd,
    Class(CharClass),
    Concat(Vec<Ast>),
    Alt(Vec<Ast>),
    Quest { sub: Box<Ast>, greedy: bool },
    Star { sub: Box<Ast>, greedy: bool },
    Plus { sub: Box<Ast>, greedy: bool },
}

struct Parser {
    chars: Vec<char>,
    pos: usize,
    ignore_case: bool,
}

enum ClassAtom {
    Char(char),
    Shorthand(u8),
}

impl Parser {
    fn new(pattern: &str, ignore_case: bool) -> Self {
        Self {
            chars: pattern.chars().collect(),
            pos: 0,
            ignore_case,
        }
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn next(&mut self) -> Option<char> {
        let ch = self.peek()?;
        self.pos += 1;
        Some(ch)
    }

    fn parse_hex_n(&mut self, count: usize) -> Option<char> {
        if self.pos + count > self.chars.len() {
            return None;
        }
        let mut val = 0u32;
        for i in 0..count {
            let d = self.chars[self.pos + i].to_digit(16)?;
            val = (val << 4) | d;
        }
        let ch = char::from_u32(val)?;
        self.pos += count;
        Some(ch)
    }

    fn parse_escape_atom(&mut self, in_class: bool) -> Result<ClassAtom, String> {
        let esc = self.next().ok_or_else(|| "trailing backslash".to_string())?;
        Ok(match esc {
            'd' => ClassAtom::Shorthand(SH_D),
            'D' => ClassAtom::Shorthand(SH_NOT_D),
            's' => ClassAtom::Shorthand(SH_S),
            'S' => ClassAtom::Shorthand(SH_NOT_S),
            'w' => ClassAtom::Shorthand(SH_W),
            'W' => ClassAtom::Shorthand(SH_NOT_W),
            'n' => ClassAtom::Char('\n'),
            'r' => ClassAtom::Char('\r'),
            't' => ClassAtom::Char('\t'),
            'f' => ClassAtom::Char('\u{000C}'),
            'v' => ClassAtom::Char('\u{000B}'),
            '0' => ClassAtom::Char('\0'),
            'b' if in_class => ClassAtom::Char('\u{0008}'),
            'x' => ClassAtom::Char(self.parse_hex_n(2).unwrap_or('x')),
            'u' => ClassAtom::Char(self.parse_hex_n(4).unwrap_or('u')),
            other => ClassAtom::Char(other),
        })
    }

    fn parse_char_class(&mut self) -> Result<Ast, String> {
        let negated = if self.peek() == Some('^') {
            self.pos += 1;
            true
        } else {
            false
        };
        let mut cls = CharClass::new(negated, self.ignore_case);
        let mut first = true;
        while let Some(ch) = self.peek() {
            if ch == ']' && !first {
                self.pos += 1;
                cls.normalize();
                return Ok(Ast::Class(cls));
            }
            first = false;
            self.pos += 1;
            let atom = if ch == '\\' {
                self.parse_escape_atom(true)?
            } else {
                ClassAtom::Char(ch)
            };
            match atom {
                ClassAtom::Shorthand(flag) => {
                    cls.shorthands |= flag;
                }
                ClassAtom::Char(lo) => {
                    if self.peek() == Some('-') && self.chars.get(self.pos + 1).copied() != Some(']') {
                        let save_dash = self.pos;
                        self.pos += 1; // consume '-'
                        let next_raw = self.next().ok_or_else(|| "unclosed character class".to_string())?;
                        let hi_atom = if next_raw == '\\' {
                            self.parse_escape_atom(true)?
                        } else {
                            ClassAtom::Char(next_raw)
                        };
                        match hi_atom {
                            ClassAtom::Char(hi) => {
                                if lo > hi {
                                    return Err(format!("invalid character range {}-{}", lo, hi));
                                }
                                cls.push_range(lo, hi);
                            }
                            ClassAtom::Shorthand(_) => {
                                // Shorthand after '-': treat '-' literally
                                self.pos = save_dash;
                                cls.push_single(lo);
                            }
                        }
                    } else {
                        cls.push_single(lo);
                    }
                }
            }
        }
        Err("unclosed character class".to_string())
    }

    fn try_parse_brace_quant(&mut self) -> Result<Option<(usize, Option<usize>)>, String> {
        let start = self.pos;
        let mut min_str = String::new();
        while let Some(c) = self.peek() {
            if c.is_ascii_digit() {
                min_str.push(c);
                self.pos += 1;
            } else {
                break;
            }
        }
        if min_str.is_empty() {
            self.pos = start;
            return Ok(None);
        }
        let min_rep: usize = min_str.parse().map_err(|_| "repeat overflow".to_string())?;
        if min_rep > MAX_REPEAT_EXPAND {
            return Err("repeat bound exceeds ceiling".to_string());
        }
        match self.peek() {
            Some('}') => {
                self.pos += 1;
                Ok(Some((min_rep, Some(min_rep))))
            }
            Some(',') => {
                self.pos += 1;
                let mut max_str = String::new();
                while let Some(c) = self.peek() {
                    if c.is_ascii_digit() {
                        max_str.push(c);
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                if self.peek() != Some('}') {
                    self.pos = start;
                    return Ok(None);
                }
                self.pos += 1;
                if max_str.is_empty() {
                    Ok(Some((min_rep, None)))
                } else {
                    let max_rep: usize = max_str.parse().map_err(|_| "repeat overflow".to_string())?;
                    if max_rep < min_rep || max_rep > MAX_REPEAT_EXPAND {
                        return Err("invalid {m,n} repeat bounds".to_string());
                    }
                    Ok(Some((min_rep, Some(max_rep))))
                }
            }
            _ => {
                self.pos = start;
                Ok(None)
            }
        }
    }

    fn expand_bounded(sub: Ast, min: usize, max: Option<usize>, greedy: bool) -> Ast {
        let mut seq: Vec<Ast> = (0..min).map(|_| sub.clone()).collect();
        match max {
            None => seq.push(Ast::Star { sub: Box::new(sub), greedy }),
            Some(m) => for _ in min..m { seq.push(Ast::Quest { sub: Box::new(sub.clone()), greedy }); },
        }
        if seq.is_empty() { Ast::Empty } else if seq.len() == 1 { seq.pop().unwrap() } else { Ast::Concat(seq) }
    }

    fn consume_greedy_flag(&mut self) -> bool {
        if self.peek() == Some('?') { self.pos += 1; false } else { true }
    }

    fn parse_alt(&mut self, in_group: bool) -> Result<Ast, String> {
        let mut branches: Vec<Ast> = Vec::new();
        loop {
            branches.push(self.parse_concat(in_group)?);
            if self.peek() == Some('|') { self.pos += 1; } else { break; }
        }
        Ok(if branches.len() == 1 { branches.pop().unwrap() } else { Ast::Alt(branches) })
    }

    fn parse_concat(&mut self, in_group: bool) -> Result<Ast, String> {
        let mut items: Vec<Ast> = Vec::new();
        while let Some(ch) = self.peek() {
            if ch == '|' || (in_group && ch == ')') { break; }
            if !in_group && ch == ')' { return Err("unmatched ')'".to_string()); }
            let mut atom = self.parse_atom()?;
            if let Some(qch) = self.peek() {
                match qch {
                    '?' => { self.pos += 1; let greedy = self.consume_greedy_flag(); atom = Ast::Quest { sub: Box::new(atom), greedy }; }
                    '*' => { self.pos += 1; let greedy = self.consume_greedy_flag(); atom = Ast::Star { sub: Box::new(atom), greedy }; }
                    '+' => { self.pos += 1; let greedy = self.consume_greedy_flag(); atom = Ast::Plus { sub: Box::new(atom), greedy }; }
                    '{' => {
                        self.pos += 1;
                        if let Some((min, max)) = self.try_parse_brace_quant()? {
                            let greedy = self.consume_greedy_flag();
                            atom = Self::expand_bounded(atom, min, max, greedy);
                        } else {
                            self.pos -= 1;
                        }
                    }
                    _ => {}
                }
            }
            items.push(atom);
        }
        if items.is_empty() {
            Ok(Ast::Empty)
        } else if items.len() == 1 {
            Ok(items.pop().unwrap())
        } else {
            Ok(Ast::Concat(items))
        }
    }

    fn parse_atom(&mut self) -> Result<Ast, String> {
        let ch = self.next().ok_or_else(|| "unexpected end of regex".to_string())?;
        match ch {
            '.' => Ok(Ast::AnyNoNewline),
            '^' => Ok(Ast::AssertStart),
            '$' => Ok(Ast::AssertEnd),
            '[' => self.parse_char_class(),
            '(' => {
                if self.peek() == Some('?') {
                    self.pos += 1;
                    if self.peek() == Some(':') {
                        self.pos += 1;
                    } else {
                        return Err("unsupported (?...) group extension".to_string());
                    }
                }
                let inner = self.parse_alt(true)?;
                if self.next() != Some(')') {
                    return Err("unclosed '(' group".to_string());
                }
                Ok(inner)
            }
            '\\' => match self.parse_escape_atom(false)? {
                ClassAtom::Char(c) => {
                    let fc = if self.ignore_case { fold_char_icase(c) } else { c };
                    Ok(Ast::Literal(fc))
                }
                ClassAtom::Shorthand(flag) => {
                    let mut cls = CharClass::new(false, self.ignore_case);
                    cls.shorthands = flag;
                    Ok(Ast::Class(cls))
                }
            },
            '*' | '+' | '?' => Err(format!("dangling quantifier '{}'", ch)),
            other => {
                let fc = if self.ignore_case {
                    fold_char_icase(other)
                } else {
                    other
                };
                Ok(Ast::Literal(fc))
            }
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum Inst {
    AnyNoNewline,
    Char(char),
    Class(usize),
    AssertStart,
    AssertEnd,
    Jump(usize),
    Split(usize, usize),
    Match,
}

pub struct PikeVm {
    insts: Vec<Inst>,
    classes: Vec<CharClass>,
    ignore_case: bool,
    /// Precomputed initial NFA epsilon-closure PCs when every start transition is `Char` or `Class`
    /// (no `^`/`$` anchors, `Match`, or `.` wildcard in initial closure).
    fast_start_pcs: Option<Vec<usize>>,
}

#[derive(Clone, Copy)]
struct Thread {
    pc: usize,
    start_utf16: usize,
}

pub struct PikeVmScratch {
    clist: Vec<Thread>,
    nlist: Vec<Thread>,
    slist: Vec<Thread>,
    visited: Vec<u32>,
    step_gen: u32,
    eps_stack: Vec<(usize, usize)>,
}

impl PikeVmScratch {
    pub fn new() -> Self {
        Self {
            clist: Vec::with_capacity(64),
            nlist: Vec::with_capacity(64),
            slist: Vec::with_capacity(32),
            visited: Vec::new(),
            step_gen: 1,
            eps_stack: Vec::with_capacity(64),
        }
    }

    fn prepare_step(&mut self, inst_len: usize) {
        if self.visited.len() < inst_len {
            self.visited.resize(inst_len, 0);
        }
        self.step_gen = self.step_gen.wrapping_add(1);
        if self.step_gen == 0 {
            self.visited.fill(0);
            self.step_gen = 1;
        }
    }
}

impl PikeVm {
    pub fn compile(pattern: &str, ignore_case: bool) -> Result<Self, String> {
        let mut parser = Parser::new(pattern, ignore_case);
        let ast = parser.parse_alt(false)?;
        if parser.pos != parser.chars.len() {
            return Err("unexpected trailing characters in regex".to_string());
        }
        let mut vm = Self {
            insts: Vec::with_capacity(64),
            classes: Vec::new(),
            ignore_case,
            fast_start_pcs: None,
        };
        vm.emit_ast(&ast);
        vm.insts.push(Inst::Match);
        vm.fast_start_pcs = vm.compute_fast_start_pcs();
        Ok(vm)
    }

    fn compute_fast_start_pcs(&self) -> Option<Vec<usize>> {
        let mut visited = vec![false; self.insts.len()];
        let mut stack = vec![0usize];
        let mut pcs = Vec::new();
        while let Some(pc) = stack.pop() {
            if visited[pc] {
                continue;
            }
            visited[pc] = true;
            match self.insts[pc] {
                Inst::Jump(t) => stack.push(t),
                Inst::Split(hi, lo) => {
                    stack.push(lo);
                    stack.push(hi);
                }
                Inst::Char(_) | Inst::Class(_) => pcs.push(pc),
                Inst::AnyNoNewline | Inst::AssertStart | Inst::AssertEnd | Inst::Match => {
                    return None;
                }
            }
        }
        if pcs.is_empty() { None } else { Some(pcs) }
    }

    fn emit_ast(&mut self, ast: &Ast) {
        match ast {
            Ast::Empty => {}
            Ast::Literal(ch) => self.insts.push(Inst::Char(*ch)),
            Ast::AnyNoNewline => self.insts.push(Inst::AnyNoNewline),
            Ast::AssertStart => self.insts.push(Inst::AssertStart),
            Ast::AssertEnd => self.insts.push(Inst::AssertEnd),
            Ast::Class(cls) => {
                let idx = self.classes.len();
                self.classes.push(cls.clone());
                self.insts.push(Inst::Class(idx));
            }
            Ast::Concat(items) => {
                for item in items {
                    self.emit_ast(item);
                }
            }
            Ast::Alt(branches) => {
                let mut end_jumps: Vec<usize> = Vec::with_capacity(branches.len());
                for (i, branch) in branches.iter().enumerate() {
                    let is_last = i + 1 == branches.len();
                    if !is_last {
                        let split_pc = self.insts.len();
                        self.insts.push(Inst::Split(0, 0));
                        let b_start = self.insts.len();
                        self.emit_ast(branch);
                        let jmp_pc = self.insts.len();
                        self.insts.push(Inst::Jump(0));
                        end_jumps.push(jmp_pc);
                        let next_pc = self.insts.len();
                        self.insts[split_pc] = Inst::Split(b_start, next_pc);
                    } else {
                        self.emit_ast(branch);
                    }
                }
                let after = self.insts.len();
                for jmp_pc in end_jumps {
                    self.insts[jmp_pc] = Inst::Jump(after);
                }
            }
            Ast::Quest { sub, greedy } => {
                let split_pc = self.insts.len();
                self.insts.push(Inst::Split(0, 0));
                let sub_start = self.insts.len();
                self.emit_ast(sub);
                let after = self.insts.len();
                self.insts[split_pc] = if *greedy {
                    Inst::Split(sub_start, after)
                } else {
                    Inst::Split(after, sub_start)
                };
            }
            Ast::Star { sub, greedy } => {
                let split_pc = self.insts.len();
                self.insts.push(Inst::Split(0, 0));
                let sub_start = self.insts.len();
                self.emit_ast(sub);
                self.insts.push(Inst::Jump(split_pc));
                let after = self.insts.len();
                self.insts[split_pc] = if *greedy {
                    Inst::Split(sub_start, after)
                } else {
                    Inst::Split(after, sub_start)
                };
            }
            Ast::Plus { sub, greedy } => {
                let sub_start = self.insts.len();
                self.emit_ast(sub);
                let split_pc = self.insts.len();
                self.insts.push(Inst::Split(0, 0));
                let after = self.insts.len();
                self.insts[split_pc] = if *greedy {
                    Inst::Split(sub_start, after)
                } else {
                    Inst::Split(after, sub_start)
                };
            }
        }
    }

    #[inline]
    fn add_thread(
        &self,
        dest: u8, // 0 = clist, 1 = nlist, 2 = slist
        scratch: &mut PikeVmScratch,
        start_pc: usize,
        start_utf16: usize,
        at_start: bool,
        at_end: bool,
    ) {
        scratch.eps_stack.clear();
        scratch.eps_stack.push((start_pc, start_utf16));
        while let Some((pc, s_pos)) = scratch.eps_stack.pop() {
            if scratch.visited[pc] == scratch.step_gen {
                continue;
            }
            scratch.visited[pc] = scratch.step_gen;
            match self.insts[pc] {
                Inst::Jump(target) => scratch.eps_stack.push((target, s_pos)),
                Inst::Split(hi_prio, lo_prio) => {
                    scratch.eps_stack.push((lo_prio, s_pos));
                    scratch.eps_stack.push((hi_prio, s_pos));
                }
                Inst::AssertStart => if at_start { scratch.eps_stack.push((pc + 1, s_pos)); },
                Inst::AssertEnd => if at_end { scratch.eps_stack.push((pc + 1, s_pos)); },
                Inst::AnyNoNewline | Inst::Char(_) | Inst::Class(_) | Inst::Match => {
                    let t = Thread { pc, start_utf16: s_pos };
                    match dest {
                        1 => scratch.nlist.push(t),
                        2 => scratch.slist.push(t),
                        _ => scratch.clist.push(t),
                    }
                }
            }
        }
    }

    #[inline]
    fn start_pc_matches(&self, pc: usize, raw_ch: char, folded_ch: char) -> bool {
        match self.insts[pc] {
            Inst::Char(expected) => folded_ch == expected,
            Inst::Class(cidx) => self.classes[cidx].matches(raw_ch),
            _ => false,
        }
    }

    /// Executes leftmost-first regex search over `text`, returning UTF-16 `(start, end)` offsets
    /// identical to ECMAScript `RegExp.prototype.exec` `[m.index, m.index + m[0].length]`.
    pub fn find_utf16(&self, text: &str, scratch: &mut PikeVmScratch) -> Option<(usize, usize)> {
        let inst_len = self.insts.len();
        scratch.clist.clear();
        scratch.nlist.clear();

        let mut iter = text.chars().peekable();
        let mut best_match: Option<(usize, usize)> = None;
        let mut cur_utf16 = 0usize;

        if iter.peek().is_none() {
            scratch.prepare_step(inst_len);
            self.add_thread(0, scratch, 0, 0, true, true);
            for t in &scratch.clist {
                if matches!(self.insts[t.pc], Inst::Match) {
                    return Some((0, 0));
                }
            }
            return None;
        }

        while let Some(raw_ch) = iter.next() {
            let next_utf16 = cur_utf16 + raw_ch.len_utf16();

            // Fast idle path: no active partial match threads and no completed match yet
            if scratch.clist.is_empty() {
                if best_match.is_some() {
                    break;
                }
                if let Some(ref pcs) = self.fast_start_pcs {
                    let folded_ch = if self.ignore_case { fold_char_icase(raw_ch) } else { raw_ch };
                    let any_hit = pcs.iter().any(|&pc| self.start_pc_matches(pc, raw_ch, folded_ch));
                    if !any_hit {
                        cur_utf16 = next_utf16;
                        continue;
                    }
                    let next_at_end = iter.peek().is_none();
                    scratch.nlist.clear();
                    scratch.prepare_step(inst_len);
                    for &pc in pcs {
                        if self.start_pc_matches(pc, raw_ch, folded_ch) {
                            self.add_thread(1, scratch, pc + 1, cur_utf16, false, next_at_end);
                        }
                    }
                    std::mem::swap(&mut scratch.clist, &mut scratch.nlist);
                    cur_utf16 = next_utf16;
                    continue;
                }
            }

            let next_at_end = iter.peek().is_none();
            let folded_ch = if self.ignore_case { fold_char_icase(raw_ch) } else { raw_ch };

            // Materialize unanchored start threads at `cur_utf16` after existing `clist` threads if still searching
            let mut hit_match = false;
            scratch.nlist.clear();
            scratch.prepare_step(inst_len);

            let clist_len = scratch.clist.len();
            for idx in 0..clist_len {
                let t = scratch.clist[idx];
                match self.insts[t.pc] {
                    Inst::Match => {
                        best_match = Some((t.start_utf16, cur_utf16));
                        hit_match = true;
                        break;
                    }
                    Inst::AnyNoNewline => {
                        if !is_js_line_terminator(raw_ch) {
                            self.add_thread(1, scratch, t.pc + 1, t.start_utf16, false, next_at_end);
                        }
                    }
                    Inst::Char(expected) => {
                        if folded_ch == expected {
                            self.add_thread(1, scratch, t.pc + 1, t.start_utf16, false, next_at_end);
                        }
                    }
                    Inst::Class(cidx) => {
                        if self.classes[cidx].matches(raw_ch) {
                            self.add_thread(1, scratch, t.pc + 1, t.start_utf16, false, next_at_end);
                        }
                    }
                    _ => {}
                }
            }

            if !hit_match && best_match.is_none() {
                if let Some(ref pcs) = self.fast_start_pcs {
                    for &pc in pcs {
                        if self.start_pc_matches(pc, raw_ch, folded_ch) {
                            self.add_thread(1, scratch, pc + 1, cur_utf16, false, next_at_end);
                        }
                    }
                } else {
                    // General fallback for patterns with initial anchors, wildcards, or nullable start
                    scratch.slist.clear();
                    // Use dedicated step_gen for slist expansion, then restore nlist's step_gen?
                    // Simpler: expand slist before nlist or expand with fresh prepare_step into slist then step slist into nlist.
                    // Wait: nlist's visited[pc] == nlist_gen must prevent duplicate targets in nlist!
                    // So save nlist_gen, expand slist with a separate temp visited check, then restore nlist_gen!
                    let nlist_gen = scratch.step_gen;
                    scratch.prepare_step(inst_len);
                    self.add_thread(2, scratch, 0, cur_utf16, cur_utf16 == 0, false);
                    scratch.step_gen = nlist_gen;
                    let slist_len = scratch.slist.len();
                    for sidx in 0..slist_len {
                        let st = scratch.slist[sidx];
                        match self.insts[st.pc] {
                            Inst::Match => {
                                best_match = Some((st.start_utf16, cur_utf16));
                                break;
                            }
                            Inst::AnyNoNewline => {
                                if !is_js_line_terminator(raw_ch) {
                                    self.add_thread(1, scratch, st.pc + 1, st.start_utf16, false, next_at_end);
                                }
                            }
                            Inst::Char(expected) => {
                                if folded_ch == expected {
                                    self.add_thread(1, scratch, st.pc + 1, st.start_utf16, false, next_at_end);
                                }
                            }
                            Inst::Class(cidx) => {
                                if self.classes[cidx].matches(raw_ch) {
                                    self.add_thread(1, scratch, st.pc + 1, st.start_utf16, false, next_at_end);
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }

            std::mem::swap(&mut scratch.clist, &mut scratch.nlist);
            cur_utf16 = next_utf16;
            if scratch.clist.is_empty() && best_match.is_some() {
                break;
            }
        }

        // Final check at EOF (both surviving clist threads and nullable pattern at EOF)
        for t in &scratch.clist {
            if matches!(self.insts[t.pc], Inst::Match) {
                best_match = Some((t.start_utf16, cur_utf16));
                return best_match;
            }
        }
        if best_match.is_none() && self.fast_start_pcs.is_none() {
            scratch.slist.clear();
            scratch.prepare_step(inst_len);
            self.add_thread(2, scratch, 0, cur_utf16, cur_utf16 == 0, true);
            for st in &scratch.slist {
                if matches!(self.insts[st.pc], Inst::Match) {
                    return Some((cur_utf16, cur_utf16));
                }
            }
        }
        best_match
    }

    pub fn is_match(&self, text: &str, scratch: &mut PikeVmScratch) -> bool {
        self.find_utf16(text, scratch).is_some()
    }
}

/// Mirrors `findRegexMatchInText` in `apps/daemon/src/s2/history-search.ts` (line 207):
/// scans lines top-to-bottom and returns the char/UTF-16 index of the first matching line's match.
pub fn find_regex_match_in_text(text: &str, vm: &PikeVm, scratch: &mut PikeVmScratch) -> Option<usize> {
    if text.is_empty() {
        return None;
    }
    let mut offset_utf16 = 0usize;
    for raw_line in text.split('\n') {
        let has_cr = raw_line.ends_with('\r');
        let line = if has_cr {
            &raw_line[..raw_line.len() - 1]
        } else {
            raw_line
        };
        if let Some((start_utf16, _)) = vm.find_utf16(line, scratch) {
            return Some(offset_utf16 + start_utf16);
        }
        let line_utf16: usize = line.chars().map(|c| c.len_utf16()).sum();
        offset_utf16 += line_utf16 + 1;
    }
    None
}
