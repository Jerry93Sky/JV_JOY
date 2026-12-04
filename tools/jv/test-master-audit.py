"""Verify the published artifacts and run the independent reference examples."""
from collections import Counter
from fractions import Fraction
from hashlib import sha256
from pathlib import Path
import json
import runpy
import unittest

HERE = Path(__file__).resolve().parent
DOCS = HERE.parents[1] / 'docs/jv/excel-mathematical-model'
REF = runpy.run_path(str(HERE / 'master-audit-reference.py'))


def load(name):
    return REF['read'](DOCS / (name + '.json'))


class AuditTest(unittest.TestCase):
    def test_group_ids_sources_and_array_anchors(self):
        groups = load('FORMULA_GROUPS')
        books = load('DEPENDENCY_GRAPH')
        self.assertEqual(len(groups), 2828)
        grouped = {g['id']:g for g in groups}
        self.assertEqual(len(grouped), len(groups))
        for g in groups:
            key = [g[f] for f in ('family_sheet','cell','normalized_formula','array_or_data_table_range')]
            payload = json.dumps(key,ensure_ascii=False,separators=(',',':')).encode('utf-8')
            self.assertEqual(g['id'], 'JV-EXCEL-' + sha256(payload).hexdigest()[:24])
        all_cells = Counter(cell['id'] for b in books.values() for cell in b['nodes'].values())
        self.assertEqual(all_cells,{g['id']:g['occurrences'] for g in groups})
        self.assertEqual(sum(all_cells.values()),24163)
        self.assertEqual(sum(g['purpose']!='UNCLASSIFIED' for g in groups),750)
        for book in books.values():
            self.assertEqual(sum(n['kind']=='array' for n in book['nodes'].values()),14)
            missing = [a for a,n in book['nodes'].items() if n.get('unresolved')]
            self.assertEqual(len(missing),21)
            self.assertTrue(all(a.startswith('ПРМ!') for a in missing))
            self.assertEqual(book['closureByRoot']['Главная!AA18']['unresolved'],[])

    def test_rule_defect_and_example_references(self):
        rules = {r['id']:r for r in load('CORRECTIONS')}
        examples = {x['id'] for x in load('GOLDEN_DATASET')['syntheticCases']}
        self.assertEqual(len(rules),5)
        self.assertEqual(len([r for r in rules.values() if r['status']=='VALIDATED']),3)
        self.assertEqual(Counter(d['status'] for d in load('DEFECTS'))['CONFIRMED_EXCEL_DEFECT'],4)
        for d in load('DEFECTS'):
            if d['rule']: self.assertIn(d['rule'],rules)
        for r in rules.values(): self.assertTrue(set(r.get('examples',[]))<=examples)
        for mapping in load('IMPLEMENTATION_MAPPING'):
            self.assertIn(mapping['rule'],rules)
            for path in mapping['paths']: self.assertTrue((HERE.parents[1]/path).is_file(),path)

    def test_synthetic_reference(self):
        cases = load('GOLDEN_DATASET')['syntheticCases']
        self.assertEqual(cases,REF['synthetic']())
        for c in cases:
            with self.subTest(c['id']):
                if 'rows' in c:
                    rows = [(q,Fraction(v) if v is not None else None,e) for q,v,e in c['rows']]
                    if c['expected']=='ACTIVE_PRICE_UNAVAILABLE':
                        with self.assertRaisesRegex(ValueError,'Active price unavailable'): REF['order_amount'](rows,Fraction(c['discount']))
                    else: self.assertEqual(REF['order_amount'](rows,Fraction(c['discount'])),Fraction(c['expected']))
                elif 'consumption' in c:
                    a = REF['packages']([Fraction(v) for v in c['consumption']])
                    self.assertEqual(a['purchase'],c['purchase'])
                    self.assertEqual(a['allocation'],[Fraction(x) for x in c['allocation']])
                else:
                    area, shares = REF['area_shares'](c['areaInputs'])
                    self.assertEqual(area,Fraction(c['total']))
                    self.assertEqual(shares,[Fraction(x) for x in c['shares']])

    def test_capture_is_independent_and_replays_numeric_evidence(self):
        records = load('GOLDEN_DATASET')['excelCases']
        self.assertEqual(len(records),16)
        self.assertEqual(Counter(r['profile'] for r in records),{'COMPLETATION':8,'RETAIL':8})
        self.assertEqual(Counter(r['order']['status'] for r in records),{'SOURCE_ERROR':4,'SAME_BINARY64':10,'DIFFERENT_BINARY64':2})
        n = 0
        for r in records:
            self.assertEqual((r['excelVersion'],r['calculationMode']),('16.0','CalculateFullRebuild'))
            self.assertEqual(r['order']['engineStatus'],'COMPLETE')
            inputs = r['order']['sourceBoundary']
            rows = [(q,Fraction(str(inputs['activeY'][str(i)])) if q else None,None)
                    for i,q in enumerate(inputs['quantities'],11)]
            ref = REF['order_amount'](rows,Fraction(str(inputs['discount'])))
            self.assertEqual(ref,Fraction(r['order']['reference']))
            self.assertEqual(REF['comparison'](ref,r['order']['excel']),r['order']['status'])
            if r['order']['status']=='SOURCE_ERROR': self.assertTrue(r['order']['inactiveErrors'])
            for data in r['resources'].values():
                allocation = REF['packages']([Fraction(x) for x in data['rawSlotConsumption']])
                self.assertEqual(allocation['purchase'],data['purchase'])
                self.assertEqual(allocation['allocation'],[Fraction(x) for x in data['allocation']])
            self.assertEqual(REF['bits'](r['area']['excel']['value2']),r['area']['orderedBinary64'])
            if 'sliderBranches' in r:
                self.assertEqual([(v['A3'],v['C8'],v['C9']) for v in r['sliderBranches'].values()],
                                 [(1,10,3),(1,10,5),(1,20,3),(1,20,5)])
            if 'zigzag' in r:
                g = r['zigzag']
                a = g['inputs']
                expected = REF['zig_geometry'](a['widthMm'],a['leaves'],a['sealed'],a['settingsMm'],REF['decimal'])
                for cell, value in g['geometry'].items():
                    self.assertEqual(value['rational'],REF['exact'](expected[cell]))
                    self.assertEqual(value['excelBinary64'],value['orderedBinary64'])
                    if cell in ('H9','H16','H17'):
                        current = value['current']
                        self.assertEqual(Fraction(int(current['numerator']),int(current['denominator'])),expected[cell])
                    if value['status']=='DIFFERENT_BINARY64': n += 1
                self.assertNotEqual(g['sku']['identifier']['value2'],g['sku']['priceRowSku'])
                self.assertEqual(g['sku']['priceRowSku'],g['sku']['current'])
        self.assertEqual(n,6)


if __name__ == '__main__':
    unittest.main(verbosity=2)
