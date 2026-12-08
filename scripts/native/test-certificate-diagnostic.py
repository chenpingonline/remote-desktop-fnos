#!/usr/bin/env python3
"""Synthetic local RDP TLS certificate rejection; no Windows or real credentials."""
import os, pathlib, socket, ssl, struct, subprocess, tempfile, threading, time

def read_tpkt(conn):
    def take(n):
        data=bytearray()
        while len(data)<n:
            chunk=conn.recv(n-len(data))
            if not chunk:return b''
            data.extend(chunk)
        return bytes(data)
    head=take(4)
    if len(head)!=4:return b''
    return head+take(int.from_bytes(head[2:4], 'big')-4)

def classic_connect_response(der):
    # Standard MCS Connect-Response with core, network and security blocks.
    # Version 2 carries the original DER leaf in a classic RDP cert chain.
    if der:
        cert=struct.pack('<III',2,1,len(der))+der+bytes(12)
        security=struct.pack('<IIII',2,3,32,len(cert))+os.urandom(32)+cert
    else:
        security=bytes(8)
    blocks=bytes.fromhex('010c0c000400080003000000030c0800eb030000')+struct.pack('<HH',0x0c02,4+len(security))+security
    per_length=(0x8000|len(blocks)).to_bytes(2,'big')
    conference=bytes.fromhex('000500147c00012a14760a01010001c0004d63446e')+per_length+blocks
    params=bytes.fromhex('0a0100020100301a020116020103020100020101020100020101020300fff8020102')
    response=params+b'\x04\x82'+len(conference).to_bytes(2,'big')+conference
    tpdu=bytes.fromhex('02f0807f6682')+len(response).to_bytes(2,'big')+response
    return struct.pack('>BBH',3,0,4+len(tpdu))+tpdu

with tempfile.TemporaryDirectory() as tmp:
    cert, key = tmp+'/cert.pem', tmp+'/key.pem'
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1','-subj','/CN=qa.invalid','-keyout',key,'-out',cert],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    listener=socket.socket();listener.bind(('127.0.0.1',0));listener.listen()
    port=listener.getsockname()[1]
    pin_mode=os.environ.get('RD_TEST_PIN_MODE','')
    inspecting=pin_mode.startswith('probe-')
    classic_x509=pin_mode in ('probe-classic-x509','pin-classic-x509','changed-classic-x509','allow-to-x509')
    legacy_peer=classic_x509 or pin_mode in ('probe-rdp','pin-to-rdp','allow-rdp')
    classic_der=ssl.PEM_cert_to_DER_cert(pathlib.Path(cert).read_text()) if classic_x509 else None
    received_auth=[]
    requests=[]
    context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.load_cert_chain(cert,key)
    def serve():
        while True:
            try:
                conn,_=listener.accept();conn.settimeout(5)
                request=conn.recv(4096)
                if not request:conn.close();continue
                requests.append(request)
                if pin_mode=='probe-broken':
                    conn.sendall(b'invalid');conn.close();continue
                if legacy_peer:
                    conn.sendall(bytes.fromhex('0300000b06d00000123400'))
                    try:
                        if read_tpkt(conn):
                            conn.sendall(classic_connect_response(classic_der))
                            next_pdu=read_tpkt(conn)
                            # MCS erect-domain request marks successful identity
                            # verification. A disconnect PDU does not.
                            received_auth.append(next_pdu[7:8]==b'\x04')
                    except OSError:pass
                    conn.close();continue
                # TPKT/X.224 connection confirm selecting TLS + CredSSP (HYBRID).
                protocol=1 if pin_mode=='probe-tls' else 2
                conn.sendall(bytes.fromhex('030000130ed0000012340002000800')+protocol.to_bytes(4,'little'))
                try:
                    with context.wrap_socket(conn,server_side=True) as secure:
                        received_auth.append(len(secure.recv(4096)))
                except (ssl.SSLError,OSError):conn.close()
            except OSError:return
    threading.Thread(target=serve,daemon=True).start()
    env=dict(os.environ,LD_LIBRARY_PATH='/out/lib',OPENSSL_MODULES='/out/lib/ossl-modules',WLOG_LEVEL='WARN')
    bad_home=os.environ.get('RD_TEST_HOME_MODE')=='unwritable'
    for name,child in [('HOME','home'),('XDG_CONFIG_HOME','config'),('XDG_CACHE_HOME','cache'),('XDG_DATA_HOME','data')]:
        if bad_home:
            env.pop(name,None)
        else:
            directory=tmp+'/'+child;os.mkdir(directory,0o700);env[name]=directory
    if bad_home:env['HOME']='/root' 
    session_fingerprint=__import__('hashlib').sha256(ssl.PEM_cert_to_DER_cert(pathlib.Path(cert).read_text())).hexdigest()
    if pin_mode in ('changed','legacy','other-port','trusted-mismatch'):
        pin_cert=cert
        if pin_mode=='changed':
            pin_cert=tmp+'/other.pem'
            subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1','-subj','/CN=other.invalid','-keyout',tmp+'/other.key','-out',pin_cert],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        der=ssl.PEM_cert_to_DER_cert(pathlib.Path(pin_cert).read_text())
        import hashlib
        fingerprint=hashlib.sha256(der).hexdigest()
        if pin_mode=='changed':session_fingerprint=fingerprint
        else:subprocess.run([os.environ['RD_TEST_PIN_TOOL'],'127.0.0.1',str(port+1 if pin_mode=='other-port' else port),fingerprint],input=der,env=env,check=True,stdout=subprocess.DEVNULL)
    daemon=subprocess.Popen(['/out/bin/guacd','-f','-L','debug','-b','127.0.0.1','-l','14822'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,start_new_session=True)
    logs=[]
    def collect():
        for line in daemon.stderr:
            if len(logs)<5000:logs.append(line)
    threading.Thread(target=collect,daemon=True).start()
    try:
        for _ in range(50):
            try:c=socket.create_connection(('127.0.0.1',14822),timeout=1);break
            except OSError:time.sleep(.1)
        c.settimeout(30);reader=c.makefile('rb')
        def read():
            parts=[]
            while True:
                digits=b''
                while True:
                    b=reader.read(1)
                    if not b:raise EOFError()
                    if b==b'.':break
                    digits+=b
                parts.append(reader.read(int(digits)).decode())
                if reader.read(1)==b';':return parts
        def send(*parts):
            c.sendall((','.join(str(len(p))+'.'+p for p in parts)+';').encode())
        send('select','rdp');args=read();assert args[0]=='args'
        for instruction in [('size','800','600','96'),('audio',),('video',),('image','image/png'),('timezone','UTC')]:send(*instruction)
        params={'hostname':'127.0.0.1','port':str(port),'username':'synthetic-user','password':'synthetic-password','security':'any','ignore-cert':'false','disable-audio':'true'}
        if pin_mode in ('correct','changed','trusted-mismatch'):
            params['cert-fingerprints']='sha256:'+('0'*64 if pin_mode=='trusted-mismatch' else session_fingerprint)
        if inspecting:
            params.pop('username');params.pop('password')
            params['cert-fingerprints']='inspect-only'
        if pin_mode in ('pin-to-rdp','pin-classic-x509'):params['cert-fingerprints']='sha256:'+session_fingerprint
        if pin_mode=='changed-classic-x509':params['cert-fingerprints']='sha256:'+'0'*64
        if pin_mode in ('allow-rdp','allow-to-tls','allow-to-x509'):params['cert-fingerprints']='allow-legacy-once'
        send('connect',*(params.get(a,'') for a in args[1:]))
        error=None;probe=None
        for _ in range(100):
            try:message=read()
            except (EOFError,ConnectionResetError):break
            if message[0]=='rdp-probe':probe=message[1];break
            if message[0]=='error':error=message;break
        time.sleep(.3)
        data=b''.join(logs)
        if inspecting:
            assert requests and all(b'mstshash=' not in packet for packet in requests)
            if pin_mode=='probe-broken':assert probe=='failed'
            elif legacy_peer and not classic_x509:assert probe=='legacy-rdp',probe
            else:
                assert probe and ssl.PEM_cert_to_DER_cert(probe.split('-----END CERTIFICATE-----')[0]+'-----END CERTIFICATE-----')==ssl.PEM_cert_to_DER_cert(pathlib.Path(cert).read_text())
                assert not any(received_auth),'probe sent application data over TLS'
            print('Engine inspection passed: '+pin_mode)
        elif pin_mode in ('pin-to-rdp','allow-rdp','allow-to-tls','pin-classic-x509','changed-classic-x509','allow-to-x509'):
            assert requests
            assert bool(any(received_auth))==(pin_mode in ('allow-rdp','pin-classic-x509')),(pin_mode,received_auth)
            print('Session authorization passed: '+pin_mode)
        elif pin_mode=='correct':
            assert b'Certificate validation failed' not in data
            assert any(received_auth), 'matching pin did not reach NLA negotiation'
            print('Matching host/port/SHA256: certificate accepted and synthetic NLA negotiation reached')
        elif pin_mode in ('changed','trusted-mismatch'):
            assert b'Session certificate fingerprint mismatch or expired' in data
            assert not any(received_auth)
            print('Changed certificate: rejected before synthetic NLA data')
        elif bad_home:
            assert b'certificate store initialization failed' in data
            assert error and error[2]=='769'
            print('Unwritable inherited HOME: reproduced certificate-store failure and status=769 before certificate verification')
        else:
            assert b'Session certificate authorization missing' in data, 'missing session pin was not rejected'
            assert b'certificate store initialization failed' not in data
            assert error and error[2] in ('769','519'), 'expected TLS/security rejection'
            assert not any(received_auth)
            print('Missing session authorization, including legacy shared trust: rejected; status='+error[2])
        c.close()
    except BaseException:
        # This process uses only generated certificates and public synthetic
        # credentials. Preserve native evidence when a protocol check fails.
        print(b''.join(logs).decode(errors='replace'), flush=True)
        raise
    finally:
        import signal
        os.killpg(daemon.pid,signal.SIGTERM)
        daemon.wait(timeout=5);listener.close()
