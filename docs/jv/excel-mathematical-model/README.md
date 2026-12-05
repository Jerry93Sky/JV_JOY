# Excel Master Audit

| Уровень | Материалы |
| --- | --- |
| A · исходный Excel | [Структура](WORKBOOK_STRUCTURE.md), [классификация](FORMULA_CLASSIFICATION.md), [граф](DEPENDENCY_GRAPH.md), [дефекты](EXCEL_DEFECT_REGISTER.md) |
| B · математическая модель | [Line](LINE_MODEL.md), [Zigzag](ZIGZAG_MODEL.md), [Slider L3](SLIDER_L3_MODEL.md), [Slider L5](SLIDER_L5_MODEL.md), [Slider X3](SLIDER_X3_MODEL.md), [Slider X5](SLIDER_X5_MODEL.md), [Front](FRONT_MODEL.md) |
| B · общие вычисления | [Смешанный заказ](MIXED_ORDER_MODEL.md), [расходники](CONSUMABLES_MODEL.md), [стекло и работы](GLASS_AND_WORKS_MODEL.md), [цена](PRICING_MODEL.md), [корректировки](VALIDATED_CORRECTIONS.md), [решения владельца](OWNER_DECISIONS_REQUIRED.md) |
| C · реализация и переход | [Сопоставление с движком](JV_IMPLEMENTATION_GAP.md), [план миграции](MIGRATION_PLAN.md) |
| Доказательства | [Формат эталонов](GOLDEN_DATASET_GUIDE.md), [тесты](TEST_RESULTS.md), [итог](MASTER_AUDIT_REPORT.md), [статус приёмки](FINAL_STATUS.md) |

[Группы и формулы](FORMULA_GROUPS.json) · [Рёбра по адресам](DEPENDENCY_GRAPH.json) · [Дефекты](DEFECTS.json) · [Корректировки](CORRECTIONS.json) · [Эталоны](GOLDEN_DATASET.json) · [Карта кода](IMPLEMENTATION_MAPPING.json)

Excel First продолжает аудит через [актуальную классификацию](FORMULA_CLASSIFICATION.md), [модель отчёта себестоимости CC](COST_REPORT_MODEL.md) и [22 нативных сценария](EXCEL_FIRST_GOLDEN.json).

Отдельная [модель аксессуаров заказа](ORDER_ACCESSORIES_MODEL.md) связывает элементы управления, справочник, ставки монтажа и выходы F32/F36.
