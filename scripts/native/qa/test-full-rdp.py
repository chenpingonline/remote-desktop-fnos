import base64, collections, hashlib, os, pathlib, signal, socket, ssl, subprocess, time
import io, math, select, struct, tempfile
from PIL import Image

root=pathlib.Path('/qa');root.mkdir(exist_ok=True)
env=dict(os.environ,LD_LIBRARY_PATH='/out/lib',OPENSSL_MODULES='/out/lib/ossl-modules')
for key,child in [('HOME','home'),('XDG_CONFIG_HOME','config'),('XDG_CACHE_HOME','cache'),('XDG_DATA_HOME','data')]:
    p=root/child;p.mkdir(exist_ok=True);env[key]=str(p)
processes=[];handles=[]
username='rdpqa@QA.INVALID' if os.environ.get('QA_EMAIL_ACCOUNT')=='1' else 'rdpqa'
password='' if os.environ.get('QA_EMPTY_PASSWORD')=='1' else 'synthetic-rdp-qa-only'
blackhole=[]
if os.environ.get('QA_BLACKHOLE_KDC')=='1':
    config=root/'krb5.conf'
    config.write_text('[libdefaults]\n default_realm = QA.INVALID\n dns_lookup_kdc = false\n dns_lookup_realm = false\n[realms]\n QA.INVALID = {\n  kdc = 127.0.0.1:1088\n }\n')
    env['KRB5_CONFIG']=str(config)
    # Accept transport connections but never answer Kerberos. No external traffic.
    for kind in (socket.SOCK_DGRAM,socket.SOCK_STREAM):
        sink=socket.socket(socket.AF_INET,kind);sink.bind(('127.0.0.1',1088))
        if kind==socket.SOCK_STREAM:sink.listen(8)
        blackhole.append(sink)
def launch(name,args,custom_env=None):
    out=open(root/(name+'.log'),'wb');handles.append(out)
    p=subprocess.Popen(args,env=custom_env or os.environ,stdout=out,stderr=subprocess.STDOUT,start_new_session=True)
    processes.append(p);return p
def wait_port(port):
    for _ in range(200):
        try:
            c=socket.create_connection(('127.0.0.1',port),timeout=.5);c.close();return
        except OSError:time.sleep(.1)
    raise RuntimeError('port not ready '+str(port))
try:
    # The image can outlive a fixture certificate. Pin a fresh certificate for this run.
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN=localhost', '-keyout', '/etc/xrdp/key.pem', '-out', '/etc/xrdp/cert.pem'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    shadow=os.environ.get('QA_SERVER')=='shadow'
    if not password and not shadow:
        raise ValueError('Empty-password QA requires the NLA shadow server')
    if shadow:
        shadow_env=dict(env,LD_LIBRARY_PATH='/qa-shadow/lib',DISPLAY=':91')
        launch('xvfb',['Xvfb',':91','-screen','0','1024x768x24','-nolisten','tcp','-ac'],shadow_env)
        for _ in range(100):
            if pathlib.Path('/tmp/.X11-unix/X91').exists():break
            time.sleep(.1)
        launch('xterm',['xterm','-geometry','80x24+20+20','-fg','white','-bg','black','-e','sh','-c','i=0; while [ "$i" -lt 60 ]; do printf "NLA GFX synthetic desktop tick %s\\n" "$i"; i=$((i+1)); sleep 0.5; done; exec sleep 90'],shadow_env)
        config=subprocess.check_output(['python3','-c',"import ctypes; l=ctypes.CDLL('/qa-shadow/lib/libfreerdp3.so.3'); l.freerdp_settings_get_config_path.restype=ctypes.c_char_p; print(l.freerdp_settings_get_config_path().decode())"],env=shadow_env,text=True).strip()
        cert_path=pathlib.Path(config)/'shadow';cert_path.mkdir(parents=True,exist_ok=True)
        import shutil
        shutil.copyfile('/etc/xrdp/cert.pem',cert_path/'shadow.crt')
        shutil.copyfile('/etc/xrdp/key.pem',cert_path/'shadow.key')
        hashed=subprocess.check_output(['openssl','dgst','-md4','-provider','default','-provider','legacy'],input=password.encode('utf-16le'),env=env).decode().split()[-1]
        sam=root/'sam';sam.write_text(username+':::'+hashed+':\n');sam.chmod(0o600)
        launch('shadow',['/qa-shadow/bin/freerdp-shadow-cli','/port:3389','/bind-address:127.0.0.1','/sec:nla','/sam-file:'+str(sam),'/log-level:DEBUG'],shadow_env)
    else:
        launch('sesman',['/usr/sbin/xrdp-sesman','--nodaemon'])
        launch('xrdp',['/usr/sbin/xrdp','--nodaemon'])
    wait_port(3389)
    socket_dir = tempfile.TemporaryDirectory()
    engine_socket = os.path.join(socket_dir.name, 'guacd.sock')
    launch('guacd', ['/out/bin/guacd', '-f', '-L', 'debug', '-b', engine_socket], env)
    c = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    for _ in range(200):
        try:
            c.connect(engine_socket)
            break
        except (FileNotFoundError, ConnectionRefusedError):
            time.sleep(.1)
    else:
        raise RuntimeError('private engine socket did not become ready')
    fingerprint=hashlib.sha256(ssl.PEM_cert_to_DER_cert(pathlib.Path('/etc/xrdp/cert.pem').read_text())).hexdigest()
    c.settimeout(12 if blackhole else 60);f=c.makefile('rb')
    def send(*parts):c.sendall((','.join(str(len(str(p)))+'.'+str(p) for p in parts)+';').encode())
    def read():
        parts=[]
        while True:
            digits=b''
            while True:
                b=f.read(1)
                if not b:raise EOFError()
                if b==b'.':break
                digits+=b
            parts.append(f.read(int(digits)).decode())
            if f.read(1)==b';':return parts
    send('select','rdp');args=read();assert args[0]=='args'
    for ins in [('size','1024','768','96'),('audio','audio/L16','audio/L8'),('video',),('image','image/png','image/jpeg'),('timezone','UTC')]:send(*ins)
    params={'hostname':'127.0.0.1','port':'3389','username':username,'password':password,'security':'any','ignore-cert':'false','disable-audio':'false','cert-fingerprints':'sha256:'+fingerprint,'resize-method':'display-update'}
    if os.environ.get('QA_DOMAIN'):params['domain']=os.environ['QA_DOMAIN']
    if os.environ.get('QA_DISABLE_GFX')=='1':params['disable-gfx']='true';params['force-lossless']='true'
    transfer_drive = root / 'transfer-drive'
    if os.environ.get('QA_FILE_TRANSFER') == '1':
        transfer_drive.mkdir(mode=0o700)
        params.update({'enable-drive': 'true', 'drive-name': 'fnOS Transfer',
                       'drive-path': str(transfer_drive)})
    send('connect',*(params.get(a,'') for a in args[1:]))
    seen=collections.Counter();started=time.monotonic();deadline=started+60;images={};valid_image=False
    audio_streams = {}
    def track_audio(msg):
        if msg[0] == 'audio':
            audio_streams[msg[1]] = msg[2]
            send('ack', msg[1], 'OK', 0)
        elif msg[0] == 'end':
            audio_streams.pop(msg[1], None)
    while time.monotonic()<deadline:
        msg=read();op=msg[0];seen[op]+=1;track_audio(msg)
        if op=='error':raise RuntimeError(str(msg))
        if op=='sync':send('sync',msg[1])
        if op=='img':images[msg[1]]={'type':msg[4],'data':bytearray()}
        if op=='blob' and msg[1] in images:images[msg[1]]['data'].extend(base64.b64decode(msg[2]))
        if op=='end' and msg[1] in images:
            result=images.pop(msg[1]);data=bytes(result['data'])
            if len(data)>500 and any(high-low>64 for low,high in Image.open(io.BytesIO(data)).convert('RGB').getextrema()):
                (root/('frame.png' if data.startswith(b'\x89PNG') else 'frame.jpg')).write_bytes(data)
                valid_image=True
        if valid_image and (not shadow or time.monotonic()-started>=8):
            raw=(root/'guacd.log').read_text(errors='replace')
            assert 'winpr_int_assert' not in raw, 'native assertion during connected desktop'
            assert 'RDP_STAGE_' not in raw and 'RDP_AUTH_NTLM_PASSWORD_ACCOUNT' not in raw
            if env.get('WLOG_LEVEL')=='WARN':
                assert 'Using package: Negotiate' not in raw and 'Acquired client credentials' not in raw
            if shadow and params.get('disable-gfx')!='true':assert 'RDPGFX channel will be used' in raw
            if blackhole:
                assert not select.select(blackhole,[],[],0)[0], 'Non-domain account attempted Kerberos'
            print('FULL RDP AUTH + LIVE IMAGE PASS',params['security'],'gfx disabled',params.get('disable-gfx','false'),'seconds',round(time.monotonic()-started,2),dict(seen),flush=True)
            break
    else:raise RuntimeError('no image '+str(dict(seen)))
    if os.environ.get('QA_FILE_TRANSFER') == '1':
        c.settimeout(18)

        def next_matching(predicate):
            deadline = time.monotonic() + 18
            while time.monotonic() < deadline:
                msg = read()
                if msg[0] == 'sync':
                    send('sync', msg[1])
                if msg[0] == 'error':
                    raise RuntimeError(str(msg))
                if predicate(msg):
                    return msg
            raise AssertionError('file stream response timed out')

        def upload(filename, data, expected=None, accepted=True):
            send('file', 10, f'application/octet-stream;size={len(data) if expected is None else expected}', filename)
            ack = next_matching(lambda msg: msg[:2] == ['ack', '10'])
            assert (ack[3] == '0') == accepted, ack
            if accepted:
                for offset in range(0, len(data), 6048):
                    send('blob', 10, base64.b64encode(data[offset:offset + 6048]).decode())
                    assert next_matching(lambda msg: msg[:2] == ['ack', '10'])[3] == '0'
            send('end', 10)

        binary = bytes(range(256)) * 47
        upload('upload.bin', binary)
        upload('upload.bin', b'', accepted=False)
        upload('incomplete.bin', b'12', expected=3)
        for _ in range(40):
            if not (transfer_drive / 'incomplete.bin').exists():
                break
            time.sleep(.05)
        assert not (transfer_drive / 'incomplete.bin').exists()

        # Test the redirected filesystem from the remote OS.
        for _ in range(60):
            result = subprocess.run(['runuser', '-u', 'rdpqa', '--',
                      'find', '/home/rdpqa', '-name', 'upload.bin'],
                      text=True, capture_output=True, timeout=5).stdout.splitlines()
            if result:
                mounted_upload = pathlib.Path(result[0])
                break
            time.sleep(.2)
        else:
            subprocess.run(['runuser', '-u', 'rdpqa', '--', 'ls', '-la',
                            '/home/rdpqa', '/home/rdpqa/thinclient_drives'], check=False)
            for log in pathlib.Path('/home/rdpqa').rglob('*chansrv*.log'):
                print(log, log.read_text(errors='replace')[-6000:], flush=True)
            raise AssertionError('XRDP did not mount the redirected drive')
        assert subprocess.check_output(['runuser', '-u', 'rdpqa', '--',
                                         'cat', str(mounted_upload)]) == binary
        download_dir = mounted_upload.parent / 'Download'
        def download(name, contents, directory=False):
            begin = next_matching(lambda msg: msg[0] == 'file' and msg[3] == name)
            expected = ('application/x-fnos-directory;size=0' if directory
                        else 'application/octet-stream;size=' + str(len(contents)))
            assert begin[2] == expected, begin
            index = begin[1]
            result = bytearray()
            send('ack', index, 'OK', 0)
            while True:
                chunk = next_matching(lambda msg: msg[0] in ('blob', 'end') and msg[1] == index)
                if chunk[0] == 'end':
                    break
                result.extend(base64.b64decode(chunk[2]))
                send('ack', index, 'OK', 0)
            assert result == contents

        remote_user = ['runuser', '-u', 'rdpqa', '--']
        subprocess.run(remote_user + ['mkdir', str(download_dir / 'folder')], check=True, timeout=8)
        download('folder', b'', directory=True)
        for name, contents in [('folder/download.bin', binary), ('empty.bin', b'')]:
            subprocess.run(remote_user + ['tee', str(download_dir / name)], input=contents,
                           stdout=subprocess.DEVNULL, check=True, timeout=8)
            download(name.replace('/', chr(92)), contents)
        print('RDP redirected-drive files and empty directory verified, including nested and empty files', flush=True)
        c.settimeout(60)
    if not shadow:
        # Feed the XRDP session's sound sink the same PCM framing used by its
        # PulseAudio module. Match samples received through RDPSND and guacd.
        for _ in range(100):
            sinks = [path for folder in ('/run/xrdp', '/tmp/.xrdp')
                     for path in pathlib.Path(folder).rglob('xrdp_chansrv_audio_out_socket_*')]
            if sinks:
                break
            time.sleep(.1)
        assert sinks, 'XRDP sound output channel did not open'
        samples = [round(8000 * math.sin(i * math.tau / 100)) for i in range(100)]
        tone = b''.join(struct.pack('<hh', sample, sample) for sample in samples)
        block = tone * 20
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sink:
            sink.connect(str(sinks[0]))
            for _ in range(10):
                sink.sendall(struct.pack('<II', 0, len(block) + 8) + block)
            sink.sendall(struct.pack('<II', 1, 8))
            received_audio = bytearray()
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                msg = read()
                track_audio(msg)
                if msg[0] == 'sync':
                    send('sync', msg[1])
                if msg[0] == 'blob' and audio_streams.get(msg[1], '').startswith('audio/L16;'):
                    received_audio.extend(base64.b64decode(msg[2]))
                    if tone * 4 in received_audio:
                        break
            else:
                raise AssertionError('Expected test tone missing from RDP audio')
        print('RDP test tone received through packaged sound channel', flush=True)
        # Read and write the desktop selection across the actual CLIPRDR channel.
        selection = ['xclip', '-selection', 'clipboard', '-target', 'UTF8_STRING']
        desktop_env = dict(os.environ, DISPLAY=':10', XAUTHORITY='/home/rdpqa/.Xauthority')
        # XRDP 0.9.x converts each UTF-16 code unit independently. XRDP 0.10+
        # in the unicode fixture supports supplementary characters end to end.
        supplementary = os.environ.get('QA_UNICODE_XRDP') == '1'
        sample = ('中文' + ('𠮷😀 👩‍💻' if supplementary else '') + r' \u4e2d').encode()
        for _ in range(20):
            send('clipboard', '9', 'text/plain')
            send('blob', '9', base64.b64encode(sample).decode())
            send('end', '9')
            time.sleep(.25)
            try:
                result = subprocess.run(selection + ['-out'], env=desktop_env,
                                        capture_output=True, timeout=2)
            except subprocess.TimeoutExpired:
                continue
            if result.returncode == 0 and result.stdout == sample:
                break
        else:
            raise AssertionError('Unicode text did not reach the XRDP clipboard')
        # Announce each new value once. Read the actual selection immediately
        # after the matching server acknowledgement, with no sleeps or retries.
        for index in range(1, 11):
            tag = f'{index:08x}'
            latest = f'{index:02d} '.encode() + sample
            send('clipboard', '9', 'text/plain;fnos-id=' + tag)
            send('blob', '9', base64.b64encode(latest).decode())
            send('end', '9')
            status_stream = None
            status = bytearray()
            while True:
                msg = read()
                if msg[0] == 'sync':
                    send('sync', msg[1])
                elif msg[0] == 'clipboard' and msg[2] == 'application/x-fnos-rdp-text-status':
                    status_stream = msg[1]
                elif msg[0] == 'blob' and msg[1] == status_stream:
                    status.extend(base64.b64decode(msg[2]))
                elif msg[0] == 'end' and msg[1] == status_stream:
                    assert status.decode() == tag + ':ok', status
                    break
            result = subprocess.run(selection + ['-out'], env=desktop_env,
                                    capture_output=True, check=True, timeout=3)
            assert result.stdout == latest, (index, result.stdout)
            reply = (f'{index:02d} 从远端返回' + ('𠀀🚀' if supplementary else '')).encode()
            subprocess.run(selection + ['-in'], input=reply, env=desktop_env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
            stream = None
            received = bytearray()
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                msg = read()
                if msg[0] == 'sync':
                    send('sync', msg[1])
                elif msg[0] == 'clipboard' and msg[2] == 'text/plain':
                    stream = msg[1]
                    received.clear()
                elif msg[0] == 'blob' and msg[1] == stream:
                    received.extend(base64.b64decode(msg[2]))
                elif msg[0] == 'end' and msg[1] == stream and received == reply:
                    break
            else:
                raise AssertionError('Unicode text did not return from the XRDP clipboard')
        print('10 bidirectional XRDP clipboard rounds matched, supplementary characters:', supplementary, flush=True)
    c.close()
except BaseException:
    for path in root.glob('*.log'):
        print('\nLOG',path.name, path.read_text(errors='replace')[-30000:],flush=True)
    for path in [pathlib.Path('/var/log/xrdp.log'),pathlib.Path('/var/log/xrdp-sesman.log')]:
        if path.exists():print('\nLOG',path,path.read_text(errors='replace')[-15000:],flush=True)
    raise
finally:
    for p in reversed(processes):
        if p.poll() is None:os.killpg(p.pid,signal.SIGTERM)
    for p in reversed(processes):
        try:p.wait(timeout=5)
        except subprocess.TimeoutExpired:os.killpg(p.pid,signal.SIGKILL)
    for f in handles:f.close()
    for sink in blackhole:sink.close()
