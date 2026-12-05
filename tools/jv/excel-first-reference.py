"""Replay isolated Zigzag branches with exact arithmetic and redact source pricing."""
import argparse
from fractions import Fraction
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
import runpy
from xml.etree import ElementTree
from zipfile import ZipFile

BASE = runpy.run_path(str(Path(__file__).with_name('master-audit-reference.py')))
read, exact, bits, decimal, compare = (BASE[k] for k in ('read','exact','bits','decimal','comparison'))
GEOMETRY = ('H4','H5','H6','H7','H8','H9','H13','H14','H15','H16','H17','H18','D29','D30','D31')
SETTINGS = ('P4','P24','P25','P26','P27','P28','P29','L23','P12','P13','P16','P17','D6')


def geometry(w, leaves, sealed, openings, raw, number):
    p = {key:number(value) for key,value in raw.items()}
    half = number('0.5')
    r = BASE['zig_geometry'](w, leaves, sealed, raw, number)
    r.update(H7=r['H6']-half*p['P27']+p['P24'], H8=2*r['H6']-p['P27'],
             H18=2*r['H15']-half*p['P27']-half*p['P28'])
    for cell, one, two in [('D29','H7','H16'),('D30','H8','H17'),('D31','H9','H18')]:
        r[cell] = (r[one] if openings == 1 else r[two]) - p['L23']
    r['D22'] = r['D29']+2*p['P16']+2*p['P17']-p['P12']-p['P13']+p['L23']
    r['D23'] = r['D30']+2*p['P16']+2*p['P17']-2*p['P13']+p['L23']
    r['N6'] = (openings*r['D22']+(leaves*openings-openings)*r['D23'])/1000+p['D6']/1000
    return r


def glass(use, selector, dimensions, openings, leaves):
    """Selector maps to source rows D5/D6 only. Amounts stay in private captures."""
    w, h = dimensions
    if use('Настройки!L26') <= 0 or use('Настройки!P19') >= h:
        raise ValueError('Invalid glass settings')
    if use('cut.D29')/use('Настройки!L26') <= h:
        return None
    rate = use('Прайс-Стекло!D'+str(4+selector))
    pane_height = h-use('Настройки!P19')
    multiplier = use('Настройки!L17') if use('Настройки!L21') else 1
    panes = (rate*pane_height*use('cut.D29')/1000000, rate*pane_height*use('cut.D30')/1000000,
             rate*multiplier*pane_height*use('cut.D31')/1000000)
    qty = (openings, (leaves-2)*openings, openings)
    return sum(count*amount for count,amount in zip(qty,panes))+use('Прайс-сб+монт!C23')


def classify_bits(calculated, observed):
    return 'SAME_BINARY64' if bits(float(calculated)) == bits(observed) else 'DIFFERENT_BINARY64'


def evaluate(native, request, engine):
    assert native['sourceSha256'] == request['sourceSha256'] == engine['sourceSha256']
    assert native['excelVersion'] == '16.0' and native['calculationMode'] == 'CalculateFullRebuild'
    for row in request['primaryInputWrites']:
        cell = native['inputs'][row['sheet']+'!'+row['address']]
        assert cell['value2'] == row['value'] and cell['formula'] is None and not cell['errorType']
    probe = request['probe']
    slot = probe['slot']
    source_row = slot+10
    sheet = 'Z'+str(slot)
    outputs = native['outputs']
    inputs = native['inputs']

    def value(address):
        cell = outputs.get(address) or inputs[address]
        assert not cell['errorType'], address
        return cell['value2']

    own_glass, neighbor_glass = (int(value(f'Главная!I{i}')) for i in (source_row,16))
    own_open, neighbor_open = (int(value(f'Главная!J{i}')) for i in (source_row,16))
    w,h = (int(value(f'Главная!{col}{source_row}')) for col in ('C','D'))
    leaves = ceil(decimal(value(f'Главная!L{source_row}')))
    openings = 1 if own_open<=2 else own_open-1
    seal_index = int(value('Настройки!I2'))
    sealed = value(f'#1!F{seal_index+2}') == 'ДА'
    assert value(sheet+'!D13') == ('ДА' if sealed else 'НЕТ')
    assert (value(sheet+'!D5'),value(sheet+'!D6')) == (leaves,openings)
    settings = {address:str(value('Настройки!'+address)) for address in SETTINGS}
    rational = geometry(w,leaves,sealed,openings,settings,decimal)
    native_order = geometry(w,leaves,sealed,openings,settings,float)
    observed_geometry = {}
    for address in (*GEOMETRY,'N6'):
        observation = outputs[sheet+'!'+address]
        engine_ = engine['material']['N6'] if address == 'N6' else engine['geometry'][address]
        assert Fraction(engine_) == rational[address], address
        observed_geometry[address] = {
            'excel':observation,'independent':exact(rational[address]),'engine':engine_,
            'status':compare(rational[address],observation),
            'orderedStatus':classify_bits(native_order[address],observation['value2']),
        }

    expected_glass = neighbor_glass if slot==7 else own_glass
    expected_open = neighbor_open if slot==7 else own_open
    assert value(sheet+'!C9') == expected_glass and value(sheet+'!G37') == expected_open
    original_key = 10*expected_open + (2 if leaves%2 == 0 else 1)
    isolated_key = 10*own_open + (2 if leaves%2 == 0 else 1)
    lookup = {int(value('#3!N'+str(n))):[int(value('#3!'+column+str(n))) for column in ('O','P')]
              for n in range(5,11)}
    original = [v if sealed else 0 for v in lookup[original_key]]
    isolated = [v if sealed else 0 for v in lookup[isolated_key]]
    assert [value(sheet+'!N20'),value(sheet+'!N21')] == original
    assert [Fraction(engine['material'][k]) for k in ('N20','N21')] == isolated
    assert Fraction(engine['accessoryKey']) == isolated_key
    assert engine['glassSelector'] == own_glass
    assert value(f'ПРМ!AB{24+slot}') == 1  # one active unit, so P40 service share is one

    def glass_input(address, number, cuts):
        if address.startswith('cut.'):
            return cuts[address.split('.')[1]]
        result = value(address)
        return result if type(result) is bool else number(str(result))

    glass_original = glass(lambda a:glass_input(a,float,native_order),expected_glass,(w,h),openings,leaves)
    glass_isolated = glass(lambda a:glass_input(a,decimal,rational),own_glass,(w,h),openings,leaves)
    assert glass_original is not None and glass_isolated is not None
    rate_address = 'Прайс-Стекло!D'+str(4+own_glass)
    if decimal(engine['glassRate']) != decimal(value(rate_address)):
        def use_snapshot_rate(address):
            return decimal(engine['glassRate']) if address == rate_address else glass_input(address,decimal,rational)
        assert Fraction(engine['glassPrice']) == glass(use_snapshot_rate,own_glass,(w,h),openings,leaves)
    distance = abs(int(bits(float(engine['glassRate'])),16)-int(bits(value(rate_address)),16))
    cost = sum(value(f'CC!X{n}') for n in range(29,36))+value('Прайс-сб+монт!C28')
    revenue = value('Главная!F36')
    loaded_cost = cost + value('CC!X38') + .07 * revenue
    report = {
        'X36':classify_bits(cost,value('CC!X36')),
        'X39':classify_bits(loaded_cost,value('CC!X39')),
        'X40':classify_bits(loaded_cost/revenue,value('CC!X40')),
        'X41':classify_bits(revenue-loaded_cost,value('CC!X41')),
    }
    return {
        'id':native['scenarioId'],'profile':native['profile'],'sourceSha256':native['sourceSha256'],
        'excelVersion':native['excelVersion'],'calculationMode':native['calculationMode'],
        'inputs':{'slot':slot,'widthMm':w,'heightMm':h,'leaves':leaves,'sealed':sealed,'openings':openings,
                  'openingSelector':own_open,'neighborOpeningSelector':neighbor_open,
                  'glassSelector':own_glass,'neighborGlassSelector':neighbor_glass,'settings':settings},
        'geometryAndMaterial':observed_geometry,
        'routing':{'glassFormula':outputs[sheet+'!C9']['formula'],'accessoryFormula':outputs[sheet+'!G37']['formula'],
                   'excelGlass':expected_glass,'independentSlotLocalGlass':own_glass,'engineGlass':engine['glassSelector'],
                   'excelAccessoryKey':original_key,'independentSlotLocalKey':isolated_key,'engineAccessoryKey':engine['accessoryKey'],
                   'excelN20N21':original,'independentSlotLocalN20N21':isolated},
        'glassPrice':{'excelVsIndependentOriginal':classify_bits(glass_original,value(sheet+'!P40')),
                      'engineVsIndependentSlotLocal':'EXACT' if Fraction(engine['glassPrice'])==glass_isolated else 'DIFFERENT',
                      'rateCell':rate_address,'rateBinary64Distance':distance,
                      'rawAmounts':'PRIVATE'},
        'costReport':{'boundary':'CC!X29:X35, packaging, CC!X38 and Главная!F36; reconstructed X36,X39:X41',
                      'comparisons':report,'engine':'UNVERIFIED_NO_REPORT_MAPPING'},
        'prm':{'batchArea':value('ПРМ!R33'),'batches':value('ПРМ!R34'),
               'originalExpressions':native['researchInterventions']},
    }


def build(manifest, native, engine):
    mapped = [{r[key]:r for r in rows} for rows,key in [(manifest,'scenarioId'),(native,'scenarioId'),(engine,'id')]]
    assert len(mapped[0]) == len(mapped[1]) == len(mapped[2]) and mapped[0].keys()==mapped[1].keys()==mapped[2].keys()
    cases = [evaluate(mapped[1][key],request,mapped[2][key]) for key,request in mapped[0].items()]
    comparisons = {}
    for profile in ('COMPLETATION','RETAIL'):
        prefix = 'ef1-'+profile.lower()+'-slot7-'
        output = lambda x:mapped[1][prefix+x]['outputs']
        numbers = lambda row,k:row[k]['value2']
        base, local, neighbor, sentinel = (output(label) for label in ('baseline','own-glass','neighbor-glass','prm-sentinel'))
        assert numbers(base,'Главная!Z16') == 0 and numbers(neighbor,'Главная!Z16') == 0
        prices = ('Z7!P40','Z7!P44','Главная!AA18')
        stays = lambda first,second,keys:all(numbers(first,k)==numbers(second,k) for k in keys)
        assert stays(base,local,prices)
        assert all(numbers(base,k)!=numbers(neighbor,k) for k in prices)
        assert stays(base,sentinel,(*prices,'CC!X39','CC!X41'))
        assert numbers(sentinel,'ПРМ!R33') == 306 and numbers(sentinel,'ПРМ!R34') == 5
        odd, changed = (output(label) for label in ('odd-own-opening','odd-neighbor-opening'))
        assert stays(odd,changed,('Z7!D6','Z7!D29','Z7!D30','Z7!D31'))
        assert [numbers(odd,k) for k in ('Z7!N20','Z7!N21')] == [0,2]
        assert [numbers(changed,k) for k in ('Z7!N20','Z7!N21')] == [1,1]
        comparisons[profile]={'EF1-D08':'own selector does not change price, inactive slot selector changes P40, P44 and AA18',
            'EF1-D09':'changing inactive opening selector changes N20/N21 with cuts unchanged',
            'EMA-D05':'sentinel changes R33/R34; AA18 and CC X39/X41 unchanged in this scenario'}
    return {'version':'1.0','baseline':'ORIGINAL_EXCEL','slotLocalModelStatus':'PROPOSED_OWNER_REVIEW',
            'cases':cases,'pairedObservations':comparisons}


def accessory_amount(unit, length_mm, count, rate, piece_charge, other_charge):
    dimension = length_mm / 1000 if unit == 2 else 1
    charge = piece_charge if unit == 1 else other_charge
    return dimension * count * rate * ((100 + charge) / 100)


def accessory_controls(workbook, expected_hash):
    assert sha256(workbook.read_bytes()).hexdigest() == expected_hash
    with ZipFile(workbook) as source:
        controls = [ElementTree.fromstring(source.read(name)).attrib for name in source.namelist()
                    if name.startswith('xl/ctrlProps/') and name.endswith('.xml')]
    controls = {attrs['fmlaLink']:attrs['fmlaRange'] for attrs in controls
                if attrs.get('fmlaLink') in {f'$B${row}' for row in range(21,25)}}
    assert controls == {f'$B${row}':"'Прайс-Аксессуары'!$B$6:$B$103" for row in range(21,25)}
    return controls


def build_accessories(manifest, snapshot, source_directory):
    requested = {r['scenarioId']:r for r in manifest}
    assert len(requested) == len(snapshot) == 14
    assert requested.keys() == {r['scenarioId'] for r in snapshot}
    controls = {}
    cases = []
    for row in snapshot:
        profile = row['profile']
        request = requested[row['scenarioId']]
        assert row['sourceSha256'] == request['sourceSha256']
        assert (row['excelVersion'],row['calculationMode']) == ('16.0','CalculateFullRebuild')
        if profile not in controls:
            controls[profile] = accessory_controls(source_directory / request['workbook'], row['sourceSha256'])
        index = request['probe']['index']
        inputs = row['inputs']
        assert inputs['Главная!B21']['value2'] == index
        length = inputs['Главная!H21']['value2']
        count = inputs['Главная!I21']['value2']
        assert (length,count) == (1800,2)
        outputs = row['outputs']
        catalog_row = index + 5
        catalog = 'Прайс-Аксессуары!'
        observed_unit = outputs['Главная!G21']
        observed_line = outputs['Главная!J21']
        own_unit = outputs[f'{catalog}C{catalog_row}']['value2'] or 0
        expected_unit = outputs[f'{catalog}C{catalog_row-1}']['value2'] or 0
        price = outputs[f'{catalog}F{catalog_row}']
        price_value = None if price['errorType'] else price['value2'] or 0
        if price['formula']:
            base, divisor = (outputs[f'{catalog}{c}{catalog_row}']['value2'] for c in ('D','E'))
            if divisor:
                assert classify_bits((base or 0)/divisor,price_value) == 'SAME_BINARY64'
            else:
                assert price['errorType'] == '#DIV/0!'
        factors = [outputs['Настройки!L'+str(n)]['value2'] for n in (14,15)]
        if request['probe']['distinctMountRates']:
            assert factors == [5,15]
        assert not outputs['Главная!AA18']['errorType']
        alternative = None
        if index > 87:
            assert all(outputs['Главная!'+a]['errorType'] == '#REF!' for a in ('G21','J21','F32','F36'))
            status = 'SOURCE_ERROR'
        elif price['errorType']:
            assert (profile,index) == ('RETAIL',3)
            assert all(outputs['Главная!'+a]['errorType'] == '#DIV/0!' for a in ('J21','F32','F36'))
            status = 'SOURCE_ERROR'
        else:
            assert not observed_unit['errorType'] and observed_unit['value2'] == expected_unit
            assert not observed_line['errorType']
            observed_amount = accessory_amount(expected_unit,length,count,price_value,*factors)
            status = classify_bits(observed_amount,observed_line['value2'])
            assert status == 'SAME_BINARY64'
            alternative = accessory_amount(own_unit,length,count,price_value,*factors)
        cases.append({
            'id':row['scenarioId'],'profile':profile,'sourceSha256':row['sourceSha256'],
            'index':index,'lengthMm':length,'quantity':count,'catalogRow':catalog_row,
            'distinctMountRates':request['probe']['distinctMountRates'],
            'excelUnit':observed_unit['value2'] if not observed_unit['errorType'] else None,
            'sameRowUnit':own_unit,'unitFormula':observed_unit['formula'],
            'amountFormula':observed_line['formula'],'sourceComparison':status,
            'amountChangesWithSameRowUnit':None if alternative is None else bits(alternative)!=bits(observed_line['value2']),
            'sourceErrors':{address:outputs['Главная!'+address]['errorType'] for address in ('G21','J21','AA18','F32','F36')
                            if outputs['Главная!'+address]['errorType']},
            'catalogPriceError':price['errorType'],
            'engine':'UNVERIFIED_NO_ORDER_ACCESSORY_MAPPING',
        })
    return {'version':'1.0','baseline':'ORIGINAL_EXCEL','localUnitModelStatus':'PROPOSED_OWNER_REVIEW',
            'excelVersion':'16.0','calculationMode':'CalculateFullRebuild','controls':controls,'cases':cases}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('manifest','capture','engine_private','output'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--accessories', nargs=3, type=Path, metavar=('MANIFEST','CAPTURE','WORKBOOK_DIRECTORY'))
    args = parser.parse_args()
    result = build(*(read(path) for path in (args.manifest,args.capture,args.engine_private)))
    if args.accessories:
        manifest, capture, source_directory = args.accessories
        result['version'] = '1.1'
        result['orderAccessories'] = build_accessories(read(manifest),read(capture),source_directory)
    args.output.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
