#!/usr/bin/env python3
"""Compare a local view inventory with the checked-in planning view registry."""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from ctr_plan import ManifestError, yaml

MAX_SETTING_DEPTH = 128

# Registry metadata such as stage, purpose and requires_dates is not view state.
OBSERVABLE_FIELDS = (
    'layout', 'filter', 'group_by', 'vertical_group_by', 'sort_by', 'visible_fields'
)


def load_registry(path: Path) -> dict[str, Any]:
    text = path.read_text(encoding='utf-8')
    if path.suffix == '.json':
        data = json.loads(text, object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant, parse_float=_finite_float)
    else:
        if yaml is None:
            raise ManifestError('PyYAML is required to read YAML registries')

        class UniqueLoader(yaml.SafeLoader):
            def construct_scalar(self, node):
                # Match JSON decoding of surrogate pairs while preserving lone surrogates.
                value = super().construct_scalar(node)
                return value.encode('utf-16-le', 'surrogatepass').decode('utf-16-le', 'surrogatepass')

            def construct_mapping(self, node, deep=False):
                if not isinstance(node, yaml.MappingNode):
                    raise ManifestError(
                        f'{path} is not valid YAML: expected a mapping, found {node.id}'
                    )
                self.flatten_mapping(node)
                pairs = self.construct_pairs(node, deep=deep)
                try:
                    return _unique_object(pairs)
                except TypeError as exc:
                    raise ValueError('invalid YAML mapping key') from exc

        UniqueLoader.add_constructor('tag:yaml.org,2002:float', _yaml_float)

        # PyYAML also raises built-in exceptions for malformed tags and escapes.
        try:
            data = yaml.load(text, Loader=UniqueLoader)
        except RecursionError as exc:
            raise ManifestError(f'{path} is not valid YAML: input is too deeply nested') from exc
        except (yaml.YAMLError, KeyError, IndexError, AttributeError,
                TypeError, ValueError, OverflowError) as exc:
            raise ManifestError(f'{path} is not valid YAML: {exc}') from exc
    if not isinstance(data, dict):
        raise ValueError('registry must contain a mapping at the root')
    return data


def _validate_setting(value: Any, active: set[int] | None = None) -> None:
    """Require the JSON value model, including string keys and finite numbers."""
    if value is None or type(value) in (str, bool, int):
        return
    if type(value) is float and math.isfinite(value):
        return
    if type(value) in (list, dict):
        active = set() if active is None else active
        if id(value) in active:
            raise ValueError('cyclic view setting')
        if len(active) >= MAX_SETTING_DEPTH:
            raise ValueError('view setting is too deeply nested')
        active.add(id(value))
        if isinstance(value, dict):
            if any(type(key) is not str for key in value):
                raise ValueError('view setting keys must be strings')
            values = value.values()
        else:
            values = value
        for item in values:
            _validate_setting(item, active)
        active.remove(id(value))
        return
    raise ValueError('view setting must be a JSON value')


def _views(document: Any, label: str) -> list[dict[str, Any]]:
    if not isinstance(document, dict) or not isinstance(document.get('views'), list):
        raise ValueError(f'{label} must contain a views list')
    views = document['views']
    for view in views:
        if (not isinstance(view, dict) or not isinstance(view.get('name'), str)
                or not view['name'].strip()):
            raise ValueError(f'{label} views must have nonempty string names')
        for field in OBSERVABLE_FIELDS:
            if field in view:
                _validate_setting(view[field])
    return views


def compare_views(registry: dict[str, Any], inventory: dict[str, Any]) -> dict[str, Any]:
    """Compare exact names and reported settings; never infer capture completeness."""
    expected_views = _views(registry, 'registry')
    captured_views = _views(inventory, 'inventory')
    if type(inventory.get('complete')) is not bool:
        raise ValueError('inventory complete must be a boolean')
    expected_names = {view['name'] for view in expected_views}
    if len(expected_names) != len(expected_views):
        raise ValueError('registry contains duplicate view names')
    counts = Counter(view['name'] for view in captured_views if view['name'] in expected_names)
    ambiguous = sorted(name for name, count in counts.items() if count > 1)
    unique = {view['name']: view for view in captured_views if counts[view['name']] == 1}
    missing = []
    divergent = []
    unobserved = []
    for expected in expected_views:
        name = expected['name']
        if name not in unique:
            if name not in counts and inventory['complete'] and not ambiguous:
                missing.append(name)
            continue
        actual = unique[name]
        for field in OBSERVABLE_FIELDS:
            if field not in expected:
                continue
            if field not in actual:
                unobserved.append({'view': name, 'field': field})
            elif json.dumps(expected[field], sort_keys=True) != json.dumps(actual[field], sort_keys=True):
                divergent.append({'view': name, 'field': field,
                                  'expected': expected[field], 'observed': actual[field]})
    status = ('unverified' if not inventory['complete'] or ambiguous or unobserved
              else 'drift' if missing or divergent else 'verified')
    return {'status': status, 'missing_views': missing, 'divergent_settings': divergent,
            'unobserved_fields': unobserved, 'ambiguous_names': ambiguous}


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate JSON key: {key}')
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError(f'invalid JSON number: {value}')


def _finite_float(value: str) -> float:
    number = float(value)
    # Comparison and reporting both use the JSON spelling of the float.
    try:
        if math.isfinite(number) and Decimal(value) == Decimal(json.dumps(number)):
            return number
    except InvalidOperation as exc:
        raise ValueError(f'invalid decimal number: {value}') from exc
    raise ValueError(f'number cannot round-trip through JSON: {value}')


def _yaml_float(loader: Any, node: Any) -> float:
    value = loader.construct_scalar(node).replace('_', '')
    if ':' in value:
        # YAML base-60 floats have an ordinary decimal fractional part.
        whole, dot, fraction = value.partition('.')
        sign = whole[:1] if whole.startswith(('+', '-')) else ''
        total = 0
        for part in whole[len(sign):].split(':'):
            if not part.isdecimal():
                raise ValueError('invalid base-60 number')
            total = total * 60 + int(part)
        value = f'{sign}{total}{dot}{fraction}'
    return _finite_float(value)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('registry', type=Path, help='view registry YAML or JSON')
    parser.add_argument('inventory', type=Path, help='captured inventory JSON')
    args = parser.parse_args()
    try:
        registry = load_registry(args.registry)
        inventory = json.loads(args.inventory.read_text(encoding='utf-8'),
                               object_pairs_hook=_unique_object,
                               parse_constant=_reject_constant, parse_float=_finite_float)
        result = compare_views(registry, inventory)
        output = json.dumps(result, indent=2, ensure_ascii=True, allow_nan=False)
    except RecursionError:
        print('error: input is too deeply nested', file=sys.stderr)
        return 2
    except (ManifestError, OSError, ValueError) as exc:
        print(f'error: {exc}', file=sys.stderr)
        return 2
    print(output)
    return 0 if result['status'] == 'verified' else 1


if __name__ == '__main__':
    sys.exit(main())
