"""Measure peer-kb passage retrieval with your own documents and question sheet."""
import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
import unicodedata


def words(value):
    return ' '.join(re.findall(r'\w+', unicodedata.normalize('NFKC', value).casefold()))


def measure(corpus, questions, profile):
    if questions is None:
        sheets = list(corpus.glob('*/all-questions.csv'))
        if len(sheets) != 1:
            raise ValueError('Supply the documents directory and the questions CSV.')
        questions = sheets[0]
    with questions.open(encoding='utf-8-sig', newline='') as sheet:
        reader = csv.DictReader(sheet)
        required = {'file', 'question', 'answer in the file?', 'source quote'}
        if not required.issubset(reader.fieldnames or ()):
            raise ValueError('Missing required question columns: ' + ', '.join(sorted(required - set(reader.fieldnames or ()))))
        rows = list(reader)
    if questions.is_relative_to(corpus):
        # Older packs contain a question sheet and several progressively larger source sets.
        expected = {r['file'] for r in rows}
        candidates = [d for d in (questions.parent / 'sets').glob('*') if d.is_dir()
                      and expected == {p.name for p in d.rglob('*') if p.is_file() and not p.name.startswith('.')}]
        if len(candidates) != 1:
            raise ValueError('Keep the question sheet outside the documents directory.')
        corpus = candidates[0]
    cli = ['node', Path(__file__).resolve().parents[1] / 'bin' / 'peer-kb.js', '--profile', profile]

    def run(*args):
        return json.loads(subprocess.check_output([*cli, *args, '--json']))

    owner = subprocess.Popen([*cli, 'serve', '--json'], stdout=subprocess.PIPE, text=True)
    try:
        if not json.loads(owner.stdout.readline())['serving']:
            raise RuntimeError('The test peer could not start')
        run('create', 'Labelled retrieval')
        run('allow-add')
        preview = run('add', corpus, '--preview')
        proposed = preview['capacity']['proposedBytes']
        growth = ['--grow-to', str(proposed)] if proposed is not None else []
        receipt = run('add', corpus, '--review', preview['review'], *growth)
        if not preview['files'] or receipt['failed'] or len(receipt['documents']) != len(preview['files']):
            raise RuntimeError('Expected every eligible source document to be saved')
        deadline = time.monotonic() + 600
        while True:
            docs = run('files')['documents']
            if len(docs) == len(preview['files']) and all(d['localIndex'] == 'loaded' for d in docs):
                break
            if any(d['indexing'] == 'failed' for d in docs) or time.monotonic() > deadline:
                raise RuntimeError('Some source documents did not become searchable')
            time.sleep(1)

        totals = Counter()
        for row in rows:
            if row['answer in the file?'] != 'yes':
                totals['without_reference_answer'] += 1
                continue
            hits = run('search', row['question'], '--limit', '5')['hits']
            if any(not hit['chunkId'] or not hit['sourceId'] for hit in hits):
                raise RuntimeError('A result is missing its citation')
            matching = [hit for hit in hits if Path(hit['name']).name == row['file']]
            quote = words(row['source quote'])
            totals['with_reference_answer'] += 1
            totals['expected_source_first'] += bool(hits and Path(hits[0]['name']).name == row['file'])
            totals['expected_source_in_five'] += bool(matching)
            totals['reference_quote_in_five'] += bool(quote) and any(
                quote in words(hit['excerpt']) for hit in matching
            )
        return dict(totals)
    finally:
        owner.terminate()
        owner.wait(timeout=55)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('documents', type=Path, help='Directory of source documents or an existing labelled pack')
    parser.add_argument('questions', type=Path, nargs='?', help='CSV of questions and reference answers')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='peer-kb-retrieval-') as tmp:
        print(json.dumps(measure(args.documents.resolve(), args.questions.resolve() if args.questions else None, Path(tmp) / 'peer'), indent=2))
