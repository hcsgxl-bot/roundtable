"""WSL transport for an owned CLI child. No credential is copied to Windows.

Reads one JSON launch description from stdin. Cancellation uses a private stop
file; the Linux process group is terminated rather than just killing wsl.exe.
"""
import codecs, json, os, pathlib, selectors, shutil, signal, subprocess, sys, time

def main():
    request=json.loads(sys.stdin.readline())
    secrets=[]
    settings=pathlib.Path.home()/'.claude/settings.json'
    if settings.is_file():
        try:
            for key,value in json.loads(settings.read_text()).get('env',{}).items():
                if any(s in key.upper() for s in ('KEY','TOKEN','SECRET','PASSWORD')) and isinstance(value,str) and value:
                    secrets.append(value)
        except (OSError,ValueError):
            pass
    def safe(text):
        for value in secrets: text=text.replace(value,'[REDACTED]')
        return text
    def emit(value):
        print(safe(json.dumps(value,ensure_ascii=False)),flush=True)
    env=dict(os.environ)
    env.pop('CLAUDECODE',None);env.pop('CLAUDE_CODE_ENTRYPOINT',None)
    # Non-interactive WSL does not load nvm's shell setup. Use an already
    # installed Node when PATH has none; never install or change shell config.
    if not shutil.which('node',path=env.get('PATH','')):
        versions=pathlib.Path.home()/'.nvm/versions/node'
        def version_key(path):
            try: return tuple(int(x) for x in path.name.lstrip('v').split('.'))
            except ValueError: return (0,)
        choices=sorted(versions.glob('v*'),key=version_key,reverse=True)
        for version in choices:
            if (version/'bin/node').is_file():
                env['PATH']=str(version/'bin')+os.pathsep+env.get('PATH','');break
    argv=list(request['argv']);argv[0]=os.path.expanduser(argv[0])
    child=subprocess.Popen(argv,cwd=request['cwd'],env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    child.stdin.write(request['prompt'].encode('utf-8'));child.stdin.close()
    emit({'bridge':'started'})
    selector=selectors.DefaultSelector()
    decoders={kind:codecs.getincrementaldecoder('utf-8')(errors='replace') for kind in ('stdout','stderr')}
    for stream,kind in ((child.stdout,'stdout'),(child.stderr,'stderr')):
        os.set_blocking(stream.fileno(),False);selector.register(stream,selectors.EVENT_READ,kind)
    deadline=time.monotonic()+request.get('timeout',600)
    stop=pathlib.Path(request['stop_file'])
    terminating=None
    try:
        while selector.get_map() or child.poll() is None:
            if terminating is None and (stop.exists() or time.monotonic()>deadline):
                terminating=time.monotonic()
                try: os.killpg(child.pid,signal.SIGTERM)
                except ProcessLookupError: pass
            if terminating is not None and time.monotonic()-terminating>3 and child.poll() is None:
                try: os.killpg(child.pid,signal.SIGKILL)
                except ProcessLookupError: pass
            for key,_ in selector.select(.15):
                data=os.read(key.fileobj.fileno(),65536)
                if not data:
                    tail=decoders[key.data].decode(b'',final=True)
                    if tail: emit({'bridge':key.data,'chunk':safe(tail)})
                    selector.unregister(key.fileobj)
                else: emit({'bridge':key.data,'chunk':safe(decoders[key.data].decode(data))})
        emit({'bridge':'exit','code':child.wait(),'cancelled':terminating is not None})
    finally:
        selector.close()
        if child.poll() is None:
            try: os.killpg(child.pid,signal.SIGKILL)
            except ProcessLookupError: pass
            child.wait()

if __name__=='__main__':
    try: main()
    except Exception as error:
        # The parent receives only a class name, never a credential-bearing traceback.
        print(json.dumps({'bridge':'error','error':type(error).__name__}),flush=True)
        sys.exit(1)
