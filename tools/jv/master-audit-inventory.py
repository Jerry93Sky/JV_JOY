"""Rebuild the master audit's normalized registry and source-cell graph (read-only)."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import runpy
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl.formula import Tokenizer
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries

HERE = Path(__file__).resolve().parent
AUDIT = runpy.run_path(str(HERE / 'inventory-excel-coverage.py'))
DOCS = HERE.parents[1] / 'docs/jv'
RUNTIME = {'IF', 'IFERROR', 'INDEX', 'MATCH', 'LOOKUP', 'VLOOKUP', 'HLOOKUP', 'INDIRECT', 'OFFSET', 'CHOOSE', 'SUMIF', 'COUNTIF', 'AND', 'OR', 'IFS'}
REPORTING_ROOTS = {'ПРМ!R34','CC!N12','CC!X12','CC!N24','CC!X24','CC!N36','CC!X36','CC!X39','CC!X40','CC!X41'}
ROOTS = {'Главная!AA18', 'Клей+акт!O5', 'Клей+акт!O18', 'ПРМ!AA32'} | REPORTING_ROOTS | {
    f'{family}{slot}!{cell}' for family, cell in [('L','Q58'), ('Z','P44'), ('S','M53'), ('F','S38')]
    for slot in range(1, 8)
}


def identifier(key):
    payload = json.dumps(key, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return 'JV-EXCEL-' + sha256(payload).hexdigest()[:24]


def purpose(sheet, address):
    match = re.fullmatch(r'([A-Z]+)(\d+)', address)
    col, row = match[1], int(match[2])
    if sheet == 'Главная':
        if address == 'F32': return 'SALE_AMOUNT_WITH_EXTRAS'
        if address == 'F36': return 'SALE_AMOUNT_AFTER_DISCOUNT'
        if 21 <= row <= 26 and col == 'G': return 'ORDER_ACCESSORY_UNIT_SELECTOR'
        if 21 <= row <= 24 and col == 'J': return 'ORDER_ACCESSORY_AMOUNT'
        if col == 'AA' and 11 <= row <= 18: return 'ORDER_AGGREGATION'
        if col in 'RSTUVWXY' and 11 <= row <= 17: return 'SALE_PRICE_TRANSFER'
        if col in ('G','K','M') and 11 <= row <= 17: return 'CONFIGURATION'
    if sheet == 'Клей+акт': return 'CONSUMABLE_ALLOCATION'
    if sheet == 'Прайс-Аксессуары':
        if 8 <= row <= 11 and col == 'B': return 'ACCESSORY_LABEL_FROM_LINE_CATALOG'
        if 8 <= row <= 11 and col == 'D': return 'ACCESSORY_COST_FROM_LINE_CATALOG'
        if 8 <= row <= 103 and col == 'E': return 'ACCESSORY_COST_FACTOR'
        if 8 <= row <= 103 and col == 'F': return 'ACCESSORY_UNIT_PRICE'
    if sheet == '#2':
        if col in ('C','D','E','F','G','H','I'):
            if row in (40,41): return 'FRONT_DOOR_LAYOUT_SASH_INPUT'
            if 42 <= row <= 44: return 'FRONT_DOOR_LAYOUT_OPTIONS'
            if 45 <= row <= 46: return 'FRONT_CUSTOM_WIDTH_OPTIONS'
    if sheet == 'Настройки':
        if col == 'I' and row in (2,4,6,8,10,12,15,17,25,27,29,31,34,36,38,40):
            return 'CONFIGURATION_SELECTOR_ALIAS'
        if address == 'L26': return 'GLASS_ASPECT_LIMIT'
    if sheet == 'ПРМ' and 25 <= row <= 32 and col in ('AA','AB','AC','U','V','W'): return 'AREA_ALLOCATION'
    if sheet == 'ПРМ':
        # B8/K8/T8 and B22/K22/T22 name three separate report tables.
        if 11 <= row <= 17:
            if col in ('C','D','E','I'): return 'REPORT_AVERAGE_SASH_MASS'
            if col in ('L','M','N','R'): return 'REPORT_SYSTEM_MASS'
            if col in ('U','V','W','AA'): return 'REPORT_AVERAGE_SASH_WIDTH'
        if 25 <= row <= 32:
            if col in ('C','D','E','F','G','H','I'): return 'REPORT_FINISH_CONSTRUCTION_COUNT'
            if col == 'L': return 'REPORT_FAMILY_ROUTER'
            if col in ('M','N','R'): return 'REPORT_ANODIZING_AREA'
        if address == 'R33': return 'REPORT_ANODIZING_AREA'
        if address == 'R34': return 'REPORT_ANODIZING_BATCH_COUNT'
    if sheet == 'CC':
        # Row groups are anchored by the cost-report headers at rows 2, 14 and 26.
        stages = (
            (5,11,'MATERIAL','FINISH'),
            (17,23,'GLASS','ASSEMBLY'),
            (29,35,'INSTALLATION','FULL'),
        )
        for top, bottom, left, right in stages:
            if not top <= row <= bottom: continue
            if col == 'C': return 'COST_REPORT_FAMILY_ROUTER'
            if col == 'D': return 'COST_REPORT_QUANTITY'
            if col in ('F','G','H','I','J','K','L','M','N'): return f'COST_REPORT_{left}'
            if col in ('P','Q','R','S','T','U','V','W','X'): return f'COST_REPORT_{right}'
        if row in (12,13,24,25,36,37):
            return {
                'N12':'COST_REPORT_MATERIAL', 'M13':'COST_REPORT_MATERIAL',
                'X12':'COST_REPORT_FINISH', 'W13':'COST_REPORT_FINISH',
                'N24':'COST_REPORT_GLASS', 'M25':'COST_REPORT_GLASS',
                'X24':'COST_REPORT_ASSEMBLY', 'W25':'COST_REPORT_ASSEMBLY',
                'N36':'COST_REPORT_INSTALLATION', 'M37':'COST_REPORT_INSTALLATION',
                'X36':'COST_REPORT_FULL', 'V37':'COST_REPORT_FULL',
                'W37':'COST_REPORT_CHECK', 'X37':'COST_REPORT_CHECK',
            }.get(address,'UNCLASSIFIED')
        return {
            'X38':'COST_REPORT_ACCESSORIES', 'X39':'COST_REPORT_FULL_WITH_REVENUE_CHARGE',
            'X40':'COST_REPORT_RATIO', 'X41':'COST_REPORT_MARGIN', 'Z4':'COST_REPORT_MODE_LABEL',
        }.get(address,'UNCLASSIFIED')
    if sheet == 'F@' and address == 'I23': return 'VALIDATION'
    blocks = {
        'L@': ('O','P','Q',50,52), 'Z@': ('N','O','P',35,38),
        'S@': ('K','L','M',46,47), 'F@': ('Q','R','S',32,33),
    }
    if sheet in blocks:
        qty, price, amount, end, first = blocks[sheet]
        if col == amount and first <= row <= first + (5 if sheet == 'F@' else 6):
            stages = {
                'L@': ('MATERIAL_SUBTOTAL','PAINT','GLASS','WORK','COST_WITH_SURCHARGE','INSTALLATION','FAMILY_TOTAL'),
                'Z@': ('MATERIAL_SUBTOTAL','WORK','GLASS','PAINT','COST_WITH_SURCHARGE','INSTALLATION','FAMILY_TOTAL'),
                'S@': ('MATERIAL_SUBTOTAL','PAINT','GLASS','WORK','COST_WITH_SURCHARGE','INSTALLATION','FAMILY_TOTAL'),
                'F@': ('MATERIAL_SUBTOTAL','PAINT','GLASS','COST_WITH_SURCHARGE','INSTALLATION','FAMILY_TOTAL'),
            }
            return stages[sheet][row - first]
        if 5 <= row <= end and col in (qty, price, amount):
            return {qty:'BOM_QUANTITY', price:'MATERIAL_UNIT_PRICE', amount:'MATERIAL_AMOUNT'}[col]
    if sheet == 'L@' and address in ('I25','I26','I27'): return 'GEOMETRY'
    if sheet == 'L@':
        if address in ('C10','D5','D6','D7','D8') or col == 'D' and 15 <= row <= 20: return 'CONFIGURATION'
        if address == 'C11': return 'GLASS_SELECTOR'
        if address in ('D23','D24','I21'): return 'VALIDATION'
        if address in ('D3','D4','D45') or col == 'I' and 42 <= row <= 49: return 'GEOMETRY'
        if col == 'C' and (28 <= row <= 30 or 36 <= row <= 41): return 'CUT_PIECE_COUNT'
        if col == 'D' and (28 <= row <= 33 or 36 <= row <= 41): return 'CUT_LENGTH'
        if col == 'C' and 46 <= row <= 51: return 'GLASS_PANE_COUNT'
        if col == 'D' and 46 <= row <= 51: return 'GLASS_PANE_WIDTH'
        if col == 'F' and 33 <= row <= 39: return 'CUT_LENGTH'
        if (col == 'F' and 43 <= row <= 48) or address == 'D54': return 'GLASS'
        if col == 'G' and 43 <= row <= 49: return 'GLASS'
        if address == 'H21': return 'VALIDATION'
        if col == 'V' and (5 <= row <= 15 or row in (17,18)): return 'PAINT'
        if address == 'X5': return 'AREA_ALLOCATION'
    if sheet == 'Z@' and address in ('H4','H5','H6','H7','H8','H9','H13','H14','H15','H16','H17','H18'): return 'GEOMETRY'
    if sheet == 'Z@' and address in ('D29','D30','D31'): return 'CUT_LENGTH'
    if sheet == 'Z@':
        if address in ('C8','D5','D6','D13','D14','D15','D16','D17'): return 'CONFIGURATION'
        if address == 'C9': return 'GLASS_SELECTOR'
        if address in ('D3','D4','D20','D21','D28'): return 'GEOMETRY'
        if address in ('D22','D23'): return 'CUT_LENGTH'
        if address in ('C21','C22','C23'): return 'CUT_PIECE_COUNT'
        if address in ('G23','H23'): return 'GLASS_ASPECT_CHECK'
        if address in ('C29','C30','C31','G26','G27','G28'): return 'GLASS_PANE_COUNT'
        if address in ('H26','H27','H28','H29','H33'): return 'GLASS'
        if address in ('G37','G38','G39','H39','G40','G41'): return 'ACCESSORY_LOOKUP'
        if address == 'W5': return 'AREA_ALLOCATION'
        if col == 'U' and row in (*range(5,16),17,18): return 'PAINT'
    if sheet == 'S@':
        if address in ('A3','C8','C9','C10','C11','D5','D6','D7','D17','D18','D20','D22','D24','D26','D28'):
            return 'CONFIGURATION'
        if address == 'C12': return 'GLASS_SELECTOR'
        if address in ('C13','C14','D3','D4','D43','D44'): return 'GEOMETRY'
        if address in ('D31','D32','D33','D34','D36','D37'): return 'CUT_LENGTH'
        if address in ('C33','C34'): return 'CUT_PIECE_COUNT'
        if col == 'J' and 5 <= row <= 33: return 'MATERIAL_BRANCH_SELECTOR'
        if col == 'C' and 47 <= row <= 49: return 'GLASS_PANE_COUNT'
        if col == 'D' and (47 <= row <= 50 or row == 53): return 'GLASS'
        if col == 'R' and (5 <= row <= 24 or row in (26,27)): return 'PAINT'
        if address == 'T5': return 'AREA_ALLOCATION'
    if sheet == 'F@':
        if address in ('C5','C6','C8','D11','D12','D13','D14','D15','D17','C17'): return 'CONFIGURATION'
        if address == 'C7': return 'GLASS_SELECTOR'
        if address in ('D20','E18') or col == 'I' and 17 <= row <= 22: return 'VALIDATION'
        if address in ('C3','C4','D3','D5'): return 'GEOMETRY'
        if address in ('I6','I7') or col == 'C' and 28 <= row <= 31: return 'GLASS_PANE_COUNT'
        if col in ('D','E') and 28 <= row <= 31: return 'GLASS_PANE_DIMENSION'
        if col == 'J' and 28 <= row <= 34: return 'FASTENER_COUNT'
        if col == 'K' and 28 <= row <= 32: return 'SUPPORT_SHIM_COUNT'
        if col == 'G' and 28 <= row <= 31: return 'GLASS_UNIT_PRICE'
        if col == 'H' and 28 <= row <= 32: return 'GLASS'
        if col == 'H' and 3 <= row <= 11: return 'GEOMETRY'
        if col == 'H' and 12 <= row <= 14: return 'CUT_LENGTH'
        if col == 'P' and 5 <= row <= 32: return 'MATERIAL_BRANCH_SELECTOR'
        if col == 'W' and (5 <= row <= 21 or row in (23,24)): return 'PAINT'
        if address == 'Y5': return 'AREA_ALLOCATION'
        if address == 'D35': return 'GLASS'
    return 'UNCLASSIFIED'


def name_index(meta):
    names = {}
    for attrs, formula in meta['defined_names']:
        scope = meta['sheets'][int(attrs['localSheetId'])]['name'] if 'localSheetId' in attrs else None
        names[scope, attrs['name'].casefold()] = formula
    return names


def references(formula, sheet, names, sheets, trail=()):
    refs, gates, unresolved = set(), set(), set()
    if not formula:
        return refs, gates, unresolved
    for token in Tokenizer('=' + formula.removeprefix('=')).items:
        if token.type == 'FUNC' and token.subtype == 'OPEN':
            fn = token.value[:-1].upper().removeprefix('_XLFN.')
            if fn in RUNTIME: gates.add(fn)
        if token.type != 'OPERAND' or token.subtype != 'RANGE':
            continue
        expr = token.value
        target, sep, raw = expr.rpartition('!')
        target = target.strip("'").replace("''", "'") if sep else sheet
        if target not in sheets:
            unresolved.add(expr)
            continue
        try:
            range_boundaries(raw)
            if '$' not in raw and not (':' in raw or re.fullmatch(r'[A-Z]{1,3}[1-9]\d*', raw)):
                raise ValueError(raw)
            refs.add((target, raw.replace('$', '')))
        except ValueError:
            key = target, raw.casefold()
            name_formula = names.get(key) or names.get((None, raw.casefold()))
            if not name_formula or key in trail:
                unresolved.add(expr)
                continue
            child, child_gates, missing = references(name_formula, target, names, sheets, (*trail, key))
            refs.update(child); gates.update(child_gates); unresolved.update(missing)
    return refs, gates, unresolved


def structural_details(path):
    ns = AUDIT['NS']
    with ZipFile(path) as book:
        workbook = ET.fromstring(book.read('xl/workbook.xml'))
        rels = {x.attrib['Id']: x.attrib['Target'] for x in ET.fromstring(book.read('xl/_rels/workbook.xml.rels'))}
        sheets = {}
        for item in workbook.findall(f'.//{ns}sheet'):
            target = rels[item.attrib[AUDIT['REL']]]
            xml = ET.fromstring(book.read(target.lstrip('/') if target.startswith('/') else 'xl/' + target))
            literals = Counter(c.attrib.get('t', 'n') for c in xml.iter(f'{ns}c')
                               if c.find(f'{ns}f') is None and (c.find(f'{ns}v') is not None or c.find(f'{ns}is') is not None))
            sheets[item.attrib['name']] = {
                'hiddenRows': [int(r.attrib['r']) for r in xml.iter(f'{ns}row') if r.attrib.get('hidden') == '1'],
                'hiddenColumnSpans': [[int(c.attrib['min']), int(c.attrib['max'])] for c in xml.iter(f'{ns}col') if c.attrib.get('hidden') == '1'],
                'literalCountsByType': dict(literals),
            }
    return sheets


def build(source):
    old = json.loads((DOCS / 'full-parity/FORMULA_DEPENDENCIES.json').read_text(encoding='utf-8'))
    workbook_inventory = json.loads((DOCS / 'full-parity/WORKBOOK_INVENTORY.json').read_text(encoding='utf-8'))['workbooks']
    groups = {(r['family_sheet'], r['cell'], r['normalized_formula'], r['array_or_data_table_range']): r for r in old}
    ids = {key: identifier(key) for key in groups}
    assert len(set(ids.values())) == len(groups)
    occurrences = Counter()
    reachable_groups = set()
    books = {}
    for profile, filename in AUDIT['NAMES'].items():
        path = source / filename
        rows, meta = AUDIT['inspect'](path)
        assert meta['sha256'] == workbook_inventory[profile]['sha256']
        names = name_index(meta)
        sheets = {item['name'] for item in meta['sheets']}
        graph, formula_cells = {}, defaultdict(list)
        for sheet, cell, formula, kind, array_span in rows:
            slot = AUDIT['SLOT'].fullmatch(sheet)
            normalized = AUDIT['expressions'](formula, sheet, int(slot[2]) if slot else None, True)[0]
            key = (slot[1] + '@' if slot else sheet, cell, normalized, array_span)
            gid = ids[key]
            occurrences[key] += 1
            refs, gates, unresolved = references(formula, sheet, names, sheets)
            qualified = f'{sheet}!{cell}'
            node = {'id': gid, 'kind': kind, 'refs': sorted(f'{s}!{r}' for s, r in refs)}
            if gates: node['conditional'] = sorted(gates)
            if unresolved: node['unresolved'] = sorted(unresolved)
            graph[qualified] = node
            if array_span:
                # The array anchor provides the value of every result cell in its span.
                x1, y1, x2, y2 = range_boundaries(array_span)
                formula_cells[sheet].extend((y, x, qualified) for y in range(y1, y2 + 1) for x in range(x1, x2 + 1))
            else:
                y, x = coordinate_to_tuple(cell)
                formula_cells[sheet].append((y, x, qualified))
        missing_roots = ROOTS - graph.keys()
        assert not missing_roots, missing_roots
        closures = {}
        for root in sorted(ROOTS):
            pending, seen, range_refs, missing_written = [root], set(), set(), set()
            while pending:
                addr = pending.pop()
                if addr in seen: continue
                seen.add(addr)
                node = graph[addr]
                range_refs.update(node['refs'])
                missing_written.update(node.get('unresolved', []))
                for dep in node['refs']:
                    sheet, area = dep.rsplit('!', 1)
                    x1, y1, x2, y2 = range_boundaries(area)
                    pending.extend(a for y, x, a in formula_cells[sheet]
                                   if (y1 or 1) <= y <= (y2 or 1048576) and (x1 or 1) <= x <= (x2 or 16384) and a not in seen)
            closures[root] = {'formulaNodes': len(seen), 'referenceRanges': len(range_refs), 'unresolved': sorted(missing_written)}
            reachable_groups.update(graph[a]['id'] for a in seen)
        books[profile] = {'sha256': meta['sha256'], 'structure': structural_details(path),
                          'closureByRoot': closures, 'nodes': graph}
    assert set(occurrences) == set(groups)
    entries = []
    for key, row in sorted(groups.items()):
        assert row['occurrences'] == occurrences[key], row['representative']
        gid = ids[key]
        role = purpose(row['family_sheet'], row['cell'])
        entries.append({'id': gid, 'purpose': role, 'onStaticOutputPath': gid in reachable_groups, **row})
    return entries, books


def compact(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':'))


def write(path, data):
    if isinstance(data, list):
        body = '[\n' + ',\n'.join(compact(item) for item in data) + '\n]'
    else:
        books = []
        for profile, book in data.items():
            header = compact({k:v for k,v in book.items() if k != 'nodes'})[:-1]
            nodes = ',\n'.join(f'{compact(a)}:{compact(value)}' for a,value in sorted(book['nodes'].items()))
            books.append(f'{compact(profile)}:{header},\n"nodes":{{\n{nodes}\n}}}}')
        body = '{\n' + ',\n'.join(books) + '\n}'
    path.write_text(body + '\n', encoding='utf-8', newline='\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    entries, graph = build(args.source)
    args.output.mkdir(parents=True, exist_ok=True)
    write(args.output / 'FORMULA_GROUPS.json', entries)
    write(args.output / 'DEPENDENCY_GRAPH.json', graph)
    print(json.dumps({'groups': len(entries), 'cells': sum(len(b['nodes']) for b in graph.values()),
                      'purpose': Counter(r['purpose'] for r in entries),
                      'onStaticOutputPath': sum(r['onStaticOutputPath'] for r in entries)}, ensure_ascii=False))
