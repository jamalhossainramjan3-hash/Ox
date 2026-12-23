#!/usr/bin/env python3
"""
Question-bank audit: duplicates, repeated concepts/stems/option sets, and Study-section overlap.
Usage: python3 audit.py <question_pack.json> <vocab_full.json> <existing_banks.json> <out_dir>
 - question_pack.json : {"questions": {category: {"items":[...]}}}
 - vocab_full.json    : the 1,583-word list (fields: w, x = Study example sentence(s))
 - existing_banks.json: {"u":[],"d":[],"f":[],"p":[],"m":[],"h":[],"g":[],"re":[],"N":[]}
Writes audit_report.json and prints a summary.  Exit code 0 always; review the flags manually.
"""
import json, re, sys, os
from collections import Counter, defaultdict

pack = json.load(open(sys.argv[1])); vocab = json.load(open(sys.argv[2]))
banks = json.load(open(sys.argv[3])); out = sys.argv[4]; os.makedirs(out, exist_ok=True)

STOP = set("the a an of to and in is that which what word closest meaning option opposite for with as by on at from be are it this these three who not does identify correctly spelled english whose differs other one sentence belong related choose following precise defines best describes".split())
def toks(s): return re.findall(r"[a-z']+", s.lower())
def ctoks(s): return [t for t in toks(s) if t not in STOP]
def jac(a, b):
    a, b = set(a), set(b); return len(a & b) / max(1, len(a | b))
def shingles(ts, n=3): return {tuple(ts[i:i+n]) for i in range(max(0, len(ts)-n+1))}

CAT = {'u':'prepositions','d':'group_verbs','f':'phrases_idioms','p':'analogy','m':'one_word_sub','h':'correct_spelling','g':'fill_blank'}
new = []   # (category, item)
for c, v in pack['questions'].items():
    for q in v['items']: new.append((c, q))
existing = []
for k, c in CAT.items():
    for q in banks[k]: existing.append((c, q['prompt'], q['options'], q['correctIndex'], q['id'], 'engine-bank'))
for q in banks['re'] + banks['N']:
    existing.append((q['category'], q['question'], q['options'], q['correctIndex'], q['id'], 'mentor/pyq'))

def sentence_of(q):
    m = re.search(r'In the sentence: "(.+?)" Which', q['prompt'])
    return m.group(1) if m else q['prompt']

report = {}
# ---- A. exact duplicates (prompt + sorted options) within new and vs existing
key = lambda p, o: (re.sub(r'\s+', ' ', p.lower()).strip(), tuple(sorted(x.lower() for x in o)))
seen = {}; exact = []
for c, p, o, ci, i, src in existing: seen[(c,) + key(p, o)] = i
for c, q in new:
    k = (c,) + key(q['prompt'], q['options'])
    if k in seen: exact.append((c, q['id'], seen[k]))
    seen[k] = q['id']
report['exact_duplicates'] = exact

# ---- B. near-duplicate prompts (same category) via content-token Jaccard + 3-gram shingles
near = []
by_cat = defaultdict(list)
for c, p, o, ci, i, src in existing: by_cat[c].append((i, ctoks(sentence_of({'prompt': p})), 'existing'))
for c, q in new: by_cat[c].append((q['id'], ctoks(sentence_of(q)), 'new'))
for c, L in by_cat.items():
    for a in range(len(L)):
        for b in range(a+1, len(L)):
            if L[a][2] == 'existing' and L[b][2] == 'existing': continue
            ta, tb = L[a][1], L[b][1]
            if len(ta) < 6 or len(tb) < 6: continue
            if jac(ta, tb) >= 0.7 or len(shingles(ta) & shingles(tb)) >= 5: near.append((c, L[a][0], L[b][0], round(jac(ta, tb), 2)))
report['near_duplicates'] = near

# ---- C. same concept: same correct answer (or same tested word) repeated within a category
concept = defaultdict(list)
for c, q in new:
    ans = q['options'][q['correctIndex']].lower()
    tested = (re.findall(r'"([^"]+)"', q['prompt']) or [''])[-1].lower() if c in ('synonym','antonym','english_definition') else ans
    if c in ('prepositions',): tested = (q.get('targetWord') or '') + '/' + ans
    if c in ('find_odd_word',): tested = tuple(sorted(x.lower() for x in q['options']))
    concept[(c, tested)].append(q['id'])
for c, p, o, ci, i, src in existing:
    ans = o[ci].lower(); t = ans
    if c in ('synonym','antonym','english_definition'): t = (re.findall(r'"([^"]+)"', p) or [''])[-1].lower()
    if (c, t) in concept: concept[(c, t)].append(i)
report['same_concept'] = [(k[0], str(k[1]), v) for k, v in concept.items() if len(v) > 1 and k[0] != 'prepositions' and k[1] != '']

# ---- D. repeated sentence stems (first 4 words) within a category
stems = defaultdict(list)
for c, q in new:
    if c in ('fill_blank', 'synonym', 'antonym'):
        s = sentence_of(q); w = toks(s)[:4]
        if len(w) == 4: stems[(c, ' '.join(w))].append(q['id'])
report['repeated_stems_ge4'] = sorted([(k[0], k[1], len(v)) for k, v in stems.items() if len(v) >= 4], key=lambda x: -x[2])

# ---- E. repeated option combinations
combos = defaultdict(list)
for c, q in new: combos[tuple(sorted(x.lower() for x in q['options']))].append(q['id'])
report['repeated_option_sets'] = [v for k, v in combos.items() if len(v) > 1]

# ---- F. Study-section overlap
study = []
for w in vocab:
    for part in re.split(r'\s/\s', w['x']):
        part = part.strip()
        if len(part.split()) >= 4: study.append((w['w'], part, ctoks(part)))
study_sh = [shingles(toks(p)) for _, p, _ in study]
exact_s, near_s, opening_s, structure_s = [], [], [], []
study_open = defaultdict(list)
for w, p, t in study: study_open[' '.join(toks(p)[:3])].append((w, p))
for c, q in new:
    texts = [sentence_of(q)]
    if c == 'fill_blank': texts = [q['prompt'].replace('_____', q['options'][q['correctIndex']])]
    for text in texts:
        tt = ctoks(text); raw = toks(text); sh = shingles(raw)
        for idx, (w, p, st) in enumerate(study):
            if re.sub(r'\W+', ' ', p.lower()).strip() == re.sub(r'\W+', ' ', text.lower()).strip(): exact_s.append((c, q['id'], w))
            elif len(tt) >= 5 and len(st) >= 4:
                j = jac(tt, st); common = len(sh & study_sh[idx])
                if j >= 0.5 or common >= 3: near_s.append((c, q['id'], w, round(j, 2), common))
        op = ' '.join(raw[:3])
        # same opening AND shares the tested word's sentence: flag only if the Study example for the SAME target word shares the opening
        tw = (q.get('targetWord') or '').lower()
        for w, p in study_open.get(op, []):
            if w.lower() == tw and tw: opening_s.append((c, q['id'], w, op))
        # structure: same first 3 words and similar length as any Study sentence of the same target word
        for w, p, st in study:
            if tw and w.lower() == tw and abs(len(raw) - len(toks(p))) <= 2 and raw[:2] == toks(p)[:2]: structure_s.append((c, q['id'], w))
report['study_exact'] = exact_s; report['study_near'] = near_s; report['study_same_opening_same_word'] = opening_s; report['study_same_structure_same_word'] = structure_s

# ---- G. definition options vs Study meanings (reconstruction check)
defs = []
meanings = [(w['w'], ctoks(w['m'])) for w in vocab] + [(w['w'], ctoks(w['s'])) for w in vocab]
for c, q in new:
    if c in ('english_definition',):
        a = ctoks(q['options'][q['correctIndex']])
        for w, m in meanings:
            if len(a) >= 3 and len(m) >= 3 and jac(a, m) >= 0.8: defs.append((q['id'], w, round(jac(a, m), 2)))
report['definition_vs_study_meaning'] = defs

# ---- H. structural integrity
bad = []
for c, q in new:
    o = q['options']
    if len(o) != 4 or len({x.strip().lower() for x in o}) != 4 or not (0 <= q['correctIndex'] < 4) or q['difficulty'] not in ('easy','medium','hard'): bad.append((c, q['id']))
report['structural_problems'] = bad
report['counts'] = {c: len(v['items']) for c, v in pack['questions'].items()}
report['position_distribution'] = dict(Counter(q['correctIndex'] for _, q in new))
json.dump(report, open(os.path.join(out, 'audit_report.json'), 'w'), ensure_ascii=False, indent=1)
print('new questions audited:', len(new), '| existing compared:', len(existing), '| Study sentences:', len(study))
for k in ['exact_duplicates','near_duplicates','same_concept','repeated_stems_ge4','repeated_option_sets','study_exact','study_near','study_same_opening_same_word','study_same_structure_same_word','definition_vs_study_meaning','structural_problems']:
    print(f'{k:36s}{len(report[k]):5d}')
print('answer positions', report['position_distribution'])
