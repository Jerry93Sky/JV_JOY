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
EXCEL_FIRST = runpy.run_path(str(HERE / 'excel-first-reference.py'))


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
        self.assertEqual(sum(g['purpose']!='UNCLASSIFIED' for g in groups),1928)
        self.assertEqual(sum(g['onStaticOutputPath'] for g in groups),1777)
        self.assertTrue(all(g['purpose']!='UNCLASSIFIED' for g in groups if g['onStaticOutputPath']))
        self.assertEqual(sum(g['family_sheet']=='CC' and g['purpose']!='UNCLASSIFIED' for g in groups),431)
        self.assertEqual(sum(g['family_sheet']=='Прайс-Аксессуары' and g['purpose']!='UNCLASSIFIED' for g in groups),179)
        for book in books.values():
            self.assertEqual(sum(n['kind']=='array' for n in book['nodes'].values()),14)
            missing = [a for a,n in book['nodes'].items() if n.get('unresolved')]
            self.assertEqual(len(missing),21)
            self.assertTrue(all(a.startswith('ПРМ!') for a in missing))
            self.assertEqual(book['closureByRoot']['Главная!AA18']['unresolved'],[])
            self.assertEqual(book['closureByRoot']['CC!X39']['formulaNodes'],6415)
            self.assertEqual(set(book['closureByRoot']['ПРМ!R34']['unresolved']),
                             {ref for address in missing for ref in book['nodes'][address]['unresolved']})

    def test_rule_defect_and_example_references(self):
        rules = {r['id']:r for r in load('CORRECTIONS')}
        examples = {x['id'] for x in load('GOLDEN_DATASET')['syntheticCases']}
        self.assertEqual(len(rules),8)
        self.assertEqual(len([r for r in rules.values() if r['status']=='VALIDATED']),3)
        self.assertEqual(Counter(d['status'] for d in load('DEFECTS'))['CONFIRMED_EXCEL_DEFECT'],8)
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

    def test_excel_first_exact_and_ordered_geometry(self):
        data = load('EXCEL_FIRST_GOLDEN')
        self.assertEqual(data['baseline'],'ORIGINAL_EXCEL')
        self.assertEqual(data['slotLocalModelStatus'],'PROPOSED_OWNER_REVIEW')
        self.assertEqual(Counter(c['profile'] for c in data['cases']),{'COMPLETATION':11,'RETAIL':11})
        observed_status = Counter()
        for case in data['cases']:
            with self.subTest(case['id']):
                self.assertEqual((case['excelVersion'],case['calculationMode']),('16.0','CalculateFullRebuild'))
                inputs = case['inputs']
                args = [inputs[k] for k in ('widthMm','leaves','sealed','openings','settings')]
                rational = EXCEL_FIRST['geometry'](*args,Fraction)
                ordered = EXCEL_FIRST['geometry'](*args,float)
                cells = case['geometryAndMaterial']
                self.assertEqual(set(cells),{*EXCEL_FIRST['GEOMETRY'],'N6'})
                for address, result in cells.items():
                    self.assertEqual(Fraction(result['engine']),rational[address])
                    self.assertEqual(Fraction(result['independent']),rational[address])
                    self.assertEqual(REF['bits'](ordered[address]),REF['bits'](result['excel']['value2']))
                    self.assertEqual(REF['comparison'](rational[address],result['excel']),result['status'])
                    observed_status[result['status']] += 1
        self.assertEqual(observed_status,{'EXACT':90,'SAME_BINARY64':210,'DIFFERENT_BINARY64':52})

    def test_excel_first_slot_isolation_and_private_report_boundaries(self):
        cases = load('EXCEL_FIRST_GOLDEN')['cases']
        indexed = {case['id']:case for case in cases}
        self.assertEqual(len(indexed),22)
        for profile in ('completation','retail'):
            group = [c for c in cases if c['profile']==profile.upper()]
            prefix = 'ef1-'+profile+'-slot7-'
            baseline, own, neighbor, odd, changed, prm = (
                indexed[prefix+suffix] for suffix in (
                    'baseline','own-glass','neighbor-glass','odd-own-opening','odd-neighbor-opening','prm-sentinel'))
            self.assertEqual(baseline['routing']['excelGlass'],own['routing']['excelGlass'])
            self.assertNotEqual(baseline['routing']['engineGlass'],own['routing']['engineGlass'])
            self.assertNotEqual(baseline['routing']['excelGlass'],neighbor['routing']['excelGlass'])
            self.assertEqual(baseline['routing']['engineGlass'],neighbor['routing']['engineGlass'])
            self.assertEqual(odd['routing']['excelN20N21'],[0,2])
            self.assertEqual(changed['routing']['excelN20N21'],[1,1])
            self.assertEqual(odd['routing']['independentSlotLocalN20N21'],[1,1])
            self.assertEqual(baseline['prm']['batches'],0)
            self.assertEqual((prm['prm']['batchArea'],prm['prm']['batches']),(306,5))
            for case in group:
                glass = case['glassPrice']
                self.assertEqual(glass['excelVsIndependentOriginal'],'SAME_BINARY64')
                self.assertEqual(glass['rateBinary64Distance'],2 if profile=='completation' else 0)
                self.assertEqual(glass['engineVsIndependentSlotLocal'],'DIFFERENT' if profile=='completation' else 'EXACT')
                self.assertEqual(glass['rawAmounts'],'PRIVATE')
                self.assertEqual(case['costReport']['comparisons'],
                                 dict.fromkeys(('X36','X39','X40','X41'),'SAME_BINARY64'))

    def test_excel_first_accessory_units_and_source_errors(self):
        data = load('EXCEL_FIRST_GOLDEN')['orderAccessories']
        self.assertEqual((data['excelVersion'],data['calculationMode']),('16.0','CalculateFullRebuild'))
        self.assertEqual(data['localUnitModelStatus'],'PROPOSED_OWNER_REVIEW')
        counts = Counter(c['sourceComparison'] for c in data['cases'])
        self.assertEqual(counts,{'SAME_BINARY64':9,'SOURCE_ERROR':5})
        for profile in ('COMPLETATION','RETAIL'):
            self.assertEqual(data['controls'][profile],
                             {f'$B${row}':"'Прайс-Аксессуары'!$B$6:$B$103" for row in range(21,25)})
            cases = [c for c in data['cases'] if c['profile']==profile]
            self.assertEqual(len(cases),7)
            for case in cases:
                self.assertEqual(case['catalogRow'],case['index']+5)
                self.assertEqual(case['engine'],'UNVERIFIED_NO_ORDER_ACCESSORY_MAPPING')
                self.assertNotIn('AA18',case['sourceErrors'])
                if case['index'] in (3,8):
                    self.assertEqual((case['excelUnit'],case['sameRowUnit']),(0,1))
                if case['distinctMountRates']:
                    self.assertTrue(case['amountChangesWithSameRowUnit'])
                if case['index'] > 87:
                    self.assertEqual(case['sourceErrors'],dict.fromkeys(('G21','J21','F32','F36'),'#REF!'))
        failure = next(c for c in data['cases'] if (c['profile'],c['index']) == ('RETAIL',3))
        self.assertEqual(failure['catalogPriceError'],'#DIV/0!')
        self.assertEqual(failure['sourceErrors'],dict.fromkeys(('J21','F32','F36'),'#DIV/0!'))
        amount = EXCEL_FIRST['accessory_amount']
        self.assertEqual(amount(1,1800,2,Fraction(100),Fraction(5),Fraction(15)),210)
        self.assertEqual(amount(2,Fraction(1800),2,Fraction(100),Fraction(5),Fraction(15)),414)


if __name__ == '__main__':
    unittest.main(verbosity=2)
