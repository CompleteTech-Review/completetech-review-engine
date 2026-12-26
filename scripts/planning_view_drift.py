#!/usr/bin/env python3
"""Compare a local view inventory with the checked-in planning view registry."""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

from ctr_plan import ManifestError, load_manifest

# Registry metadata such as stage, purpose and requires_dates is not view state.
OBSERVABLE_FIELDS = (
    'layout', 'filter', 'group_by', 'vertical_group_by', 'sort_by', 'visible_fields'
)


def load_registry(path: Path) -> dict[str, Any]:
    return load_manifest(path)


def _views(document: Any, label: str) -> list[dict[str, Any]]:
    if not isinstance(document, dict) or not isinstance(document.get('views'), list):
        raise ValueError(f'{label} must contain a views list')
    views = document['views']
    for view in views:
        if (not isinstance(view, dict) or not isinstance(view.get('name'), str)
                or not view['name'].strip()):
            raise ValueError(f'{label} views must have nonempty string names')
    return views


def compare_views(registry: dict[str, Any], inventory: dict[str, Any]) -> dict[str, Any]:
    """Compare exact names and reported settings; never infer capture completeness."""
    expected_views = _views(registry, 'registry')
    captured_views = _views(inventory, 'inventory')
    if type(inventory.get('complete')) is not bool:
        raise ValueError('inventory complete must be a boolean')
    expected_names = [view['name'] for view in expected_views]
    if len(expected_names) != len(set(expected_names)):
        raise ValueError('registry contains duplicate view names')
    counts = Counter(view['name'] for view in captured_views)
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('registry', type=Path, help='view registry YAML or JSON')
    parser.add_argument('inventory', type=Path, help='captured inventory JSON')
    args = parser.parse_args()
    try:
        registry = load_registry(args.registry)
        inventory = json.loads(args.inventory.read_text(encoding='utf-8'), object_pairs_hook=_unique_object)
        result = compare_views(registry, inventory)
    except (ManifestError, OSError, ValueError) as exc:
        print(f'error: {exc}', file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result['status'] == 'verified' else 1


if __name__ == '__main__':
    sys.exit(main())
