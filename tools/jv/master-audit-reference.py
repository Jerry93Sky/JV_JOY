"""Independent exact reference for selected order, resource and Zigzag equations."""
import argparse
from fractions import Fraction
from functools import reduce
import json
from math import ceil, isfinite
from operator import add
from pathlib import Path
import struct


def decimal(value):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        raise ValueError(f'Expected numeric input, received {value!r}')
    return Fraction(str(value))


def exact(value):
    return f'{value.numerator}/{value.denominator}'


def source_number(cell):
    if cell['errorType']:
        raise ValueError(cell['errorType'])
    return decimal(cell['value2'])


def source_integer(cell):
    value = source_number(cell)
    if value.denominator != 1:
        raise ValueError(f'Integral input expected in this scenario: {value}')
    return int(value)


def packages(consumption):
    """Consumption in package equivalents; sales minimum at positive consumption."""
    if any(n < 0 for n in consumption):
        raise ValueError('Negative package consumption')
    total = sum(consumption)
    if not total:
        return {'total': 0, 'purchase': 0, 'allocation': [0 for _ in consumption]}
    purchase = max(1, ceil(total))
    return {'total': total, 'purchase': purchase, 'allocation': [purchase * n / total for n in consumption]}


def area_shares(items):
    """Inputs are integer millimetres and quantity; output is area and per-item share."""
    if any(q < 0 or (q and (w <= 0 or h <= 0)) for w, h, q in items):
        raise ValueError('Invalid active dimensions or quantity')
    areas = [Fraction(w * h, 10**6) if q else Fraction(0) for w, h, q in items]
    total = sum(a * q for a, (_, _, q) in zip(areas, items))
    return total, [a / total if total else Fraction(0) for a in areas]


def order_amount(rows, discount):
    """Rows contain quantity and either numeric Y or an error. Read Y only when active."""
    total = Fraction(0)
    for quantity, unit, error in rows:
        if quantity < 0:
            raise ValueError('Negative quantity')
        if not quantity:
            continue
        if error or unit is None:
            raise ValueError('Active price unavailable')
        total += unit * quantity * (100 + discount) / 100
    return total


def zig_geometry(width, leaves, sealed, tune, number):
    """The expression order is explicit so Fraction and IEEE binary64 can be evaluated independently."""
    half = number('0.5')
    p4, p24, p25, p26, p27, p29 = (number(tune[key]) for key in ('P4','P24','P25','P26','P27','P29'))
    deduct = 2 * p4 if sealed else 0
    d = 2 * number(leaves) - 1
    if leaves < 2:
        raise ValueError('Zigzag width division requires at least two leaves')
    h4, h13 = number(width) - deduct - p25 - p26, number(width) - deduct - 2 * p25
    h6, h15 = h4 / d, half * h13 / d
    return {'H4':h4, 'H5':d, 'H6':h6, 'H9':2 * h6 - half * p27 - p29,
            'H13':h13, 'H14':d, 'H15':h15, 'H16':h15 + p24 - half * p27, 'H17':2 * h15 - p27}


def bits(value):
    return struct.pack('>d', value).hex()


def comparison(reference, observed):
    if observed['errorType'] or not isinstance(observed['value2'], (int, float)):
        return 'SOURCE_ERROR' if observed['errorType'] else 'UNVERIFIED'
    return ('EXACT' if Fraction(observed['value2']) == reference else
            'SAME_BINARY64' if bits(float(reference)) == bits(observed['value2']) else 'DIFFERENT_BINARY64')


def synthetic():
    cases = [
        {'id':'EMA-GOLD-001', 'rule':'EMA-RULE-01', 'rows':[[0,None,'#DIV/0!'],[2,'12.50',None]], 'discount':'-5', 'expected':'95/4'},
        {'id':'EMA-GOLD-002', 'rule':'EMA-RULE-01', 'rows':[[1,None,'#DIV/0!']], 'discount':'0', 'expected':'ACTIVE_PRICE_UNAVAILABLE'},
        {'id':'EMA-GOLD-003', 'rule':'EMA-RULE-01', 'rows':[[0,None,'#DIV/0!']], 'discount':'0', 'expected':'0/1'},
        {'id':'EMA-GOLD-004', 'rule':'EMA-RULE-02', 'consumption':['0','0'], 'purchase':0, 'allocation':['0/1','0/1']},
        {'id':'EMA-GOLD-005', 'rule':'EMA-RULE-02', 'consumption':['0','0.2','0.3'], 'purchase':1, 'allocation':['0/1','2/5','3/5']},
        {'id':'EMA-GOLD-006', 'rule':'EMA-RULE-02', 'consumption':['1','1'], 'purchase':2, 'allocation':['1/1','1/1']},
        {'id':'EMA-GOLD-007', 'rule':'EMA-RULE-02', 'consumption':['2','0.001'], 'purchase':3, 'allocation':['2000/667','1/667']},
        {'id':'EMA-GOLD-008', 'rule':'EMA-RULE-03', 'areaInputs':[[4000,2500,2],[5000,2600,3],[0,0,0]], 'total':'59/1', 'shares':['10/59','13/59','0/1']},
        {'id':'EMA-GOLD-009', 'rule':'EMA-RULE-03', 'areaInputs':[[4000,2500,0],[0,0,0]], 'total':'0/1', 'shares':['0/1','0/1']},
    ]
    for case in cases:
        case.update(source='independent-synthetic', ruleVersion='1.0', precision='exact-rational',
                    ruleStatus='REQUIRES_OWNER_APPROVAL' if case['rule']=='EMA-RULE-02' else 'VALIDATED')
    return cases


def evaluate(capture, manifest, current):
    assert capture['scenarioId'] == manifest['scenarioId'] == current['scenarioId']
    assert capture['profile'] == manifest['profile'] and capture['sourceSha256'] == manifest['sourceSha256']
    assert capture['excelVersion'] == '16.0' and capture['calculationMode'] == 'CalculateFullRebuild'
    for source, expected, calculated in [('inputs', 'primaryInputWrites', False), ('derived', 'derivedInputs', True)]:
        assert len(capture[source]) == len(manifest[expected])
        for item in manifest[expected]:
            address = item['sheet'] + '!' + item['address']
            cell = capture[source][address]
            assert cell['value2'] == item['value'] and bool(cell['formula']) == calculated and not cell['errorType'], address
            assert cell['isBlank'] == (item['value'] is None), address
    o = capture['outputs']
    for address, formula in {'Главная!AA18':'=SUM(AA11:AA17)', 'Клей+акт!O5':'=N12/SUM(N5:N11)',
                             'Клей+акт!O18':'=N25/SUM(N18:N24)'}.items():
        assert o[address]['formula'] == formula, address
    row_numbers = range(11, 18)
    quantities = [source_integer(o[f'Главная!Z{r}']) for r in row_numbers]
    prices = [o[f'Главная!Y{r}'] for r in row_numbers]
    rows = [(q, source_number(cell) if q and not cell['errorType'] else None, cell['errorType'])
            for q, cell in zip(quantities, prices)]
    total = order_amount(rows, source_number(o['Настройки!D19']))
    main = {'excel':o['Главная!AA18'], 'reference':exact(total), 'status':comparison(total, o['Главная!AA18']),
            'current':current['amount'], 'engineStatus':current['status'],
            'inactiveErrors':[f'Главная!AA{r}' for q, r in zip(quantities, row_numbers) if not q and o[f'Главная!AA{r}']['errorType']],
            'lineErrors':{f'Главная!AA{r}':o[f'Главная!AA{r}']['errorType'] for r in row_numbers},
            'sourceBoundary':{'quantities':quantities,'activeY':{str(r):o[f'Главная!Y{r}']['value2'] for q,r in zip(quantities,row_numbers) if q},
                              'discount':o['Настройки!D19']['value2']}}
    by_resource = {}
    for label, rows_range, total_key, factor_key in [('activator',range(5,12),'N12','O5'),('adhesive',range(18,25),'N25','O18')]:
        use = [source_number(o[f'Клей+акт!L{r}']) * source_number(o[f'Клей+акт!M{r}']) for r in rows_range]
        ref = packages(use)
        native = o[f'Клей+акт!{total_key}']
        factor = o[f'Клей+акт!{factor_key}']
        assert sum(ref['allocation']) == ref['purchase']
        if ref['total']:
            assert native['value2'] == ref['purchase'] and current['packageCounts'][label] == {'numerator':str(ref['purchase']), 'denominator':'1'}
        else:
            assert native['value2'] == 1 and factor['errorType'] == '#DIV/0!'
        by_resource[label] = {'purchase':ref['purchase'], 'purchaseExcel':native, 'factorExcel':factor,
                              'rawSlotConsumption':[exact(n) for n in use], 'allocation':[exact(n) for n in ref['allocation']],
                              'currentPurchase':(current['packageCounts'] or {}).get(label)}
    inputs = [(source_integer(o[f'ПРМ!U{r}']), source_integer(o[f'ПРМ!V{r}']), q)
              for r,q in zip(range(25,32),quantities)]
    area, shares = area_shares(inputs)
    assert sum(s*q for s,q in zip(shares,quantities)) == (1 if area else 0)
    ordered_areas = [float(w) * h * q / 10**6 for w,h,q in inputs]
    ordered_sum = reduce(add, ordered_areas, 0.0)
    assert bits(ordered_sum) == bits(o['ПРМ!AA32']['value2']), manifest['scenarioId']
    ordered_shares = [area_i / (ordered_sum * q) if ordered_sum and q else 0.0
                      for area_i,q in zip(ordered_areas,quantities)]
    assert all(bits(s)==bits(o[f'ПРМ!AB{r}']['value2']) for s,r in zip(ordered_shares,range(25,32))), manifest['scenarioId']
    result = {'id':capture['scenarioId'], 'profile':capture['profile'], 'sourceSha256':capture['sourceSha256'],
              'excelVersion':capture['excelVersion'], 'calculationMode':capture['calculationMode'],
              'sourceSelectors':{a:o['Главная!'+a]['value2'] for a in ('F28','B26')},
              'order':main, 'resources':by_resource, 'area':{'inputs':inputs, 'reference':exact(area),
              'excel':o['ПРМ!AA32'], 'status':comparison(area,o['ПРМ!AA32']), 'orderedBinary64':bits(ordered_sum),
              'perItemShares':[exact(s) for s in shares], 'excelShareStatuses':[comparison(s,o[f'ПРМ!AB{r}']) for r,s in zip(range(25,32),shares)]}}
    summary_cells = ['M25', 'N25', 'R31', 'M32', 'N32', 'R32']
    result['maskedSourceReferences'] = {a:o['ПРМ!'+a] for a in summary_cells}
    if result['id'].startswith('pr13e-'):
        result['sliderBranches'] = {f'S{slot}':{a:o[f'S{slot}!{a}']['value2'] for a in ('A3','C8','C9','D5','D6')}
                                    for slot in range(3,7)}
    if current.get('frontS36'):
        slot = 7 if 'slot7' in result['id'] or 'b26' in result['id'] or 'pr13e-' in result['id'] else 1
        result['frontS36'] = {'excel':o[f'F{slot}!S36'], 'current':current['frontS36']}
    if current.get('geometry'):
        tune = {a:o['Настройки!'+a]['value2'] for a in ('P4','P24','P25','P26','P27','P29')}
        width, leaves, sealed = o['Z2!D3']['value2'], o['Z2!D5']['value2'], o['Z2!D13']['value2']=='ДА'
        rational = zig_geometry(width, leaves, sealed, tune, decimal)
        binary = zig_geometry(width, leaves, sealed, tune, float)
        result['zigzag'] = {'inputs':{'widthMm':width,'leaves':leaves,'sealed':sealed,'settingsMm':tune}, 'geometry':{},
                            'sku':{'identifier':o['Z2!K9'],'priceFormula':o['Z2!O9']['formula'],
                                   'priceRowSku':o['Прайс-Line!B11']['value2'],'current':current['sku']}}
        for address, reference in rational.items():
            observation = o['Z2!'+address]
            if not isinstance(observation['value2'], (float,int)) or not isfinite(observation['value2']):
                raise ValueError(address)
            result['zigzag']['geometry'][address] = {'excel':observation,'rational':exact(reference),
                'excelBinary64':bits(observation['value2']), 'orderedBinary64':bits(binary[address]),
                'status':comparison(reference, observation), 'current':current['geometry'].get(address)}
        result['zigzag']['cutDispatch'] = {a:o['Z2!'+a] for a in ('D6','D29','D30','D31')}
    return result


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    for field in ('manifest','capture','engine','output'): p.add_argument(field)
    args = p.parse_args()
    manifest, native, current = read(args.manifest), read(args.capture), read(args.engine)['cases']
    maps = [{x['scenarioId']:x for x in group} for group in (manifest,native,current)]
    assert all(len(m)==len(group) for m,group in zip(maps,(manifest,native,current)))
    assert all(m.keys()==maps[0].keys() for m in maps)
    records = [evaluate(maps[1][k],maps[0][k],maps[2][k]) for k in maps[0]]
    out = {'schemaVersion':'1.0','engineBase':'f81aeab3cf6b984c20c49f7db86c7196ce123bd5', 'excelCases':records,
           'syntheticStatus':'PROPOSED_OR_SCOPED_VALIDATED_SEE_RULE', 'syntheticCases':synthetic()}
    Path(args.output).write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    for r in records:
        zig = [(a,d['status'],d['excelBinary64']==d['orderedBinary64']) for a,d in r.get('zigzag',{}).get('geometry',{}).items()]
        print(r['id'],r['order']['status'],len(r['order']['inactiveErrors']),r['area']['excelShareStatuses'],zig)
