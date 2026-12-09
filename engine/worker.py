"""Reusable isolated PDF worker; stdin/stdout JSON lines, one task at a time.
Resource limits apply to the worker lifetime. This is not an OS security sandbox.
"""
import json
import sys


def execute(job):
    try:
        op, args = job['op'], job['args']
        if op == 'export':
            from engine.export import export_pdf
            export_pdf(*args)
            result = None
        else:
            import pypdfium2 as pdfium
            from engine.tiles import prepare, tile_path, preview_path
            if op == 'prepare':
                source, output = args
                with pdfium.PdfDocument(source) as doc:
                    count = len(doc)
                prepare(source, output, count, lazy=True)
                result = count
            elif op == 'tile':
                result = str(tile_path(*args))
            elif op == 'preview':
                result = str(preview_path(*args))
            else:
                raise ValueError('Unknown operation')
        return {'ok': True, 'result': result}
    except KeyError:
        return {'ok': False, 'kind': 'missing'}
    except Exception:
        return {'ok': False, 'kind': 'invalid'}


def main():
    try:
        import resource
    except ImportError:
        resource = None
    if resource:
        resource.setrlimit(resource.RLIMIT_AS, (1536 * 1024**2, 1536 * 1024**2))
        resource.setrlimit(resource.RLIMIT_FSIZE, (256 * 1024**2, 256 * 1024**2))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_CPU, (600, 605))
    for line in sys.stdin:
        try:result = execute(json.loads(line))
        except Exception:result = {'ok': False, 'kind': 'invalid'}
        print(json.dumps(result), flush=True)


if __name__ == '__main__':
    main()
