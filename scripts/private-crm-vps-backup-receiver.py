#!/usr/bin/env python3
"""One-use, upload-only age ciphertext receiver; invoke only via forced SSH key."""
import argparse, datetime, hashlib, json, os, pathlib, re, signal, stat, sys, time

INSTALL = pathlib.Path('/usr/local/libexec/vishar-crm-vps-backup-receiver.py')
BASE = pathlib.Path('/srv/vishar-crm-backup')
MAX_BYTES = 2 * 1024**3
HEADER = b'age-encryption.org/v1\n'

def need(ok):
    if not ok: raise RuntimeError('Receiver refused')
def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')
def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
def exclusive(path):
    return os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb')
def receive(stream,directory,nonce,cap,receiver_hash,upload_hash,host_hash,received_at=None):
    need(re.fullmatch(r'[a-f0-9]{32}',nonce) and 1024 < cap <= MAX_BYTES)
    need(all(re.fullmatch(r'[a-f0-9]{64}',x) for x in (receiver_hash,upload_hash,host_hash)))
    # Deliberately never remove the lock, even after a refused/partial upload.
    with exclusive(directory/'attempt.lock') as lock:
        lock.write(b'consumed\n'); lock.flush(); os.fsync(lock.fileno())
    # Persist the exclusive lock's directory entry before reading any bytes.
    # A crash during upload must not reopen the still-valid one-use receiver.
    lock_dir=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(lock_dir)
    finally: os.close(lock_dir)
    partial=directory/'database.zip.age.partial'; final=directory/'database.zip.age'
    side_partial=directory/'receiver-receipt.json.partial'; side=directory/'receiver-receipt.json'
    need(not any(p.exists() or p.is_symlink() for p in (partial,final,side_partial,side)))
    digest=hashlib.sha256(); size=0
    try:
        with exclusive(partial) as out:
            first=stream.read(len(HEADER)); need(first==HEADER)
            out.write(first); digest.update(first); size=len(first)
            while chunk:=stream.read(1024*1024):
                size+=len(chunk); need(size<=cap); out.write(chunk); digest.update(chunk)
            need(size>1024); out.flush(); os.fsync(out.fileno())
        receipt={'version':1,'transfer_nonce':nonce,'encrypted_sha256':digest.hexdigest(),
                 'encrypted_bytes':size,'received_at':received_at or utc_now(),
                 'receiver_script_sha256':receiver_hash,'upload_key_fingerprint_sha256':upload_hash,
                 'vps_host_key_sha256':host_hash}
        with exclusive(side_partial) as out:
            out.write(canonical(receipt)); out.flush(); os.fsync(out.fileno())
        # Same-directory exclusive promotion; no overwrite or symbolic links.
        os.link(partial,final,follow_symlinks=False); partial.unlink()
        os.link(side_partial,side,follow_symlinks=False); side_partial.unlink()
        fd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try: os.fsync(fd)
        finally: os.close(fd)
        return receipt
    except BaseException:
        for p in (partial,final,side_partial,side): p.unlink(missing_ok=True)
        raise

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('--nonce',required=True); ap.add_argument('--expires-epoch',type=int,required=True)
    ap.add_argument('--max-bytes',type=int,required=True); ap.add_argument('--upload-key-sha256',required=True); ap.add_argument('--host-key-sha256',required=True)
    a=ap.parse_args(); now=int(time.time()); need(os.getuid()!=0 and re.fullmatch(r'[a-f0-9]{32}',a.nonce))
    need(now<a.expires_epoch<=now+3600 and 1024<a.max_bytes<=MAX_BYTES)
    need(os.environ.get('SSH_ORIGINAL_COMMAND','')=='')  # no arbitrary command even via forced key
    need(INSTALL.resolve()==INSTALL and pathlib.Path(__file__).resolve()==INSTALL and INSTALL.stat().st_uid==0 and stat.S_IMODE(INSTALL.stat().st_mode)==0o755)
    parent=BASE/a.nonce; directory=parent/'incoming'
    for p,mode,uid in ((BASE,0o711,0),(parent,0o711,0),(directory,0o700,os.getuid())):
        need(p.resolve()==p and p.is_dir() and not p.is_symlink() and p.stat().st_uid==uid and stat.S_IMODE(p.stat().st_mode)==mode)
    os.umask(0o077)
    def expired(*_): raise RuntimeError('Receiver expired')
    signal.signal(signal.SIGALRM,expired); signal.alarm(min(1800,a.expires_epoch-now))
    receive(sys.stdin.buffer,directory,a.nonce,a.max_bytes,hashlib.sha256(INSTALL.read_bytes()).hexdigest(),a.upload_key_sha256,a.host_key_sha256)
    signal.alarm(0); print('accepted')

if __name__=='__main__':
    try: main()
    except BaseException:
        print('refused',file=sys.stderr); sys.exit(1)
