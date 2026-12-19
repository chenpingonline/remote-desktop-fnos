package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const diskUpgrade = "磁盘映射需要 fnOS 1.2.0401 或更高版本，请升级飞牛系统后再使用。"

func diskMappingNotice() string {
	// The build is decimal even when fnOS pads it with a leading zero.
	full := strings.TrimPrefix(strings.TrimSpace(os.Getenv("TRIM_SYS_VERSION")), "v")
	for _, parts := range [][]string{
		strings.Split(full, "."),
		{os.Getenv("TRIM_SYS_VERSION_MAJOR"), os.Getenv("TRIM_SYS_VERSION_MINOR"), os.Getenv("TRIM_SYS_VERSION_BUILD")},
	} {
		if len(parts) != 3 {
			continue
		}
		major, e1 := strconv.ParseUint(parts[0], 10, 32)
		minor, e2 := strconv.ParseUint(parts[1], 10, 32)
		build, e3 := strconv.ParseUint(parts[2], 10, 32)
		if e1 != nil || e2 != nil || e3 != nil {
			continue
		}
		if slices.Compare([]uint64{major, minor, build}, []uint64{1, 2, 401}) < 0 {
			return diskUpgrade
		}
		return ""
	}
	return "无法识别飞牛系统版本，磁盘映射已停用。请确认 fnOS 为 1.2.0401 或更高版本。"
}

// The broker runs as the package user. Only this process needs the fnOS
// token. guacd receives an already checked fd over a private session socket.
type diskACL struct {
	Path      string `json:"path"`
	Readable  bool   `json:"readable"`
	Writable  bool   `json:"writable"`
	Deletable bool   `json:"deletable"`
}
type diskGrants struct {
	Paths []string `json:"paths"`
}
type diskAPI func(context.Context, string, map[string]any, any) error

var hostAPI = &http.Client{
	Timeout:       4 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", "/var/run/trim_open_gateway_apiscope.socket")
	}},
}

func diskCall(ctx context.Context, method string, data map[string]any, out any) error {
	token := os.Getenv("TRIM_API_TOKEN")
	if token == "" {
		return unix.EACCES
	}
	body, _ := json.Marshal(map[string]any{"reqId": randomID(), "req": method, "appName": "remote-desktop", "data": data})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://fnos/api/v1/trimapp", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := hostAPI.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var envelope struct {
		Code *int
		Data json.RawMessage
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&envelope) != nil || envelope.Code == nil || *envelope.Code != 0 {
		return unix.EACCES
	}
	return json.Unmarshal(envelope.Data, out)
}

func sharedDisks(ctx context.Context, api diskAPI) ([]string, error) {
	var grants diskGrants
	if api(ctx, "trim.file.getSharedAccessibleFolders", map[string]any{}, &grants) != nil {
		return nil, unix.EACCES
	}
	paths := []string{}
	for _, p := range grants.Paths {
		if filepath.IsAbs(p) && p != "/" && filepath.Clean(p) == p && !strings.ContainsRune(p, 0) {
			paths = append(paths, p)
		}
	}
	return paths, nil
}
func (a *App) diskFolders(w http.ResponseWriter, r *http.Request, u User) {
	uid, _ := strconv.Atoi(u.UID)
	if !a.cfg.Gateway || u.Remote || currentRemoteLogin(r) != nil || uid <= 0 {
		fail(w, 403, "DISK_GATEWAY", "请从飞牛桌面授权文件夹")
		return
	}
	if notice := diskMappingNotice(); notice != "" {
		fail(w, 403, "DISK_VERSION", notice)
		return
	}
	paths, err := sharedDisks(r.Context(), diskCall)
	if err != nil {
		fail(w, 403, "DISK_AUTH", "无法读取目录授权，请检查飞牛版本及应用权限")
		return
	}
	// The app-wide list may include other users' private folders. Only
	// disclose exact grants after checking the current user's permissions.
	var permissions []diskACL
	if len(paths) > 0 && diskCall(r.Context(), "trim.file.checkUserACL", map[string]any{"uid": uid, "path": paths}, &permissions) != nil {
		fail(w, 403, "DISK_AUTH", "无法检查飞牛目录权限")
		return
	}
	readable := make(map[string]bool)
	for _, p := range permissions {
		if p.Readable {
			readable[p.Path] = p.Writable
		}
	}
	visible, writable := []string{}, []string{}
	for _, path := range paths {
		if write, ok := readable[path]; ok {
			visible = append(visible, path)
			if write {
				writable = append(writable, path)
			}
			delete(readable, path)
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	respond(w, 200, map[string]any{"paths": visible, "writable": writable})
}

type mappedDisk struct {
	uid   int
	path  string
	write bool
	api   diskAPI
	root  *os.File
}

func (d *mappedDisk) allowed(ctx context.Context) bool {
	paths, err := sharedDisks(ctx, d.api)
	if err == nil {
		for _, p := range paths {
			if p == d.path {
				return true
			}
		}
	}
	return false
}
func (d *mappedDisk) acl(ctx context.Context, path string) diskACL {
	var acl []diskACL
	if d.api(ctx, "trim.file.checkUserACL", map[string]any{"uid": d.uid, "path": path}, &acl) != nil || len(acl) != 1 || acl[0].Path != path {
		return diskACL{}
	}
	return acl[0]
}
func openMappedDisk(ctx context.Context, api diskAPI, owner string, s Settings) (*mappedDisk, error) {
	uid, _ := strconv.Atoi(owner)
	d := &mappedDisk{uid: uid, path: s.DiskPath, write: s.DiskWrite, api: api}
	if uid <= 0 || !d.allowed(ctx) {
		return nil, unix.EACCES
	}
	acl := d.acl(ctx, d.path)
	if !acl.Readable || (d.write && !acl.Writable) {
		return nil, unix.EACCES
	}
	// Pin every component without following symlinks, including the grant root.
	root, err := os.Open("/")
	if err != nil {
		return nil, err
	}
	parts := strings.Split(d.path[1:], "/")
	for i, part := range parts {
		access := diskParentAccess
		if i == len(parts)-1 {
			access = unix.O_RDONLY
		}
		fd, e := unix.Openat(int(root.Fd()), part, access|unix.O_CLOEXEC|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
		root.Close()
		if e != nil {
			return nil, e
		}
		root = os.NewFile(uintptr(fd), part)
	}
	d.root = root
	return d, nil
}

const (
	diskWrite = 1 << iota
	diskReadWrite
	diskCreate
	diskExclusive
	diskTruncate
	diskDirectory
)

type diskTarget struct {
	parent *os.File
	name   string
	path   string
	exists bool
	acl    diskACL
}

func (d *mappedDisk) target(ctx context.Context, path string) (*diskTarget, error) {
	path = strings.ReplaceAll(path, "\\", "/")
	if !strings.HasPrefix(path, "/") {
		return nil, unix.EACCES
	}
	parts := strings.Split(path[1:], "/")
	if path == "/" {
		parts = []string{"."}
	} else {
		for _, part := range parts {
			if !validUploadName(part) {
				return nil, unix.EACCES
			}
		}
	}
	fd, err := unix.Openat(int(d.root.Fd()), ".", unix.O_DIRECTORY|unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	parent := d.path
	if path != "/" && !d.acl(ctx, parent).Readable {
		unix.Close(fd)
		return nil, unix.EACCES
	}
	for _, part := range parts[:len(parts)-1] {
		parent = filepath.Join(parent, part)
		if !d.acl(ctx, parent).Readable {
			unix.Close(fd)
			return nil, unix.EACCES
		}
		next, err := unix.Openat(fd, part, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
		unix.Close(fd)
		if err != nil {
			return nil, err
		}
		fd = next
	}
	name := parts[len(parts)-1]
	t := &diskTarget{parent: os.NewFile(uintptr(fd), path), name: name, path: filepath.Join(d.path, path)}
	var st unix.Stat_t
	err = unix.Fstatat(fd, name, &st, unix.AT_SYMLINK_NOFOLLOW)
	if err == nil {
		kind := st.Mode & unix.S_IFMT
		if kind != unix.S_IFDIR && (kind != unix.S_IFREG || st.Nlink != 1) {
			t.parent.Close()
			return nil, unix.EACCES
		}
		t.exists = true
		t.acl = d.acl(ctx, t.path)
		if !t.acl.Readable {
			t.parent.Close()
			return nil, unix.EACCES
		}
	} else if !errors.Is(err, unix.ENOENT) {
		t.parent.Close()
		return nil, err
	}
	return t, nil
}
func (d *mappedDisk) operate(ctx context.Context, op, flags byte, path, to string) (*os.File, error) {
	if !d.allowed(ctx) {
		return nil, unix.EACCES
	}
	info, err := os.Stat(d.path)
	rootInfo, statErr := d.root.Stat()
	if err != nil || statErr != nil || !os.SameFile(info, rootInfo) {
		return nil, unix.EACCES
	}
	t, err := d.target(ctx, path)
	if err != nil {
		return nil, err
	}
	defer t.parent.Close()
	fd := int(t.parent.Fd())
	if op == 'D' || op == 'R' {
		if !d.write || !t.exists || !t.acl.Deletable || t.name == "." {
			return nil, unix.EACCES
		}
		if op == 'D' {
			mode := 0
			if flags&diskDirectory != 0 {
				mode = unix.AT_REMOVEDIR
			}
			return nil, unix.Unlinkat(fd, t.name, mode)
		}
		dest, err := d.target(ctx, to)
		if err != nil {
			return nil, err
		}
		defer dest.parent.Close()
		if dest.name == "." || !d.acl(ctx, filepath.Dir(dest.path)).Writable ||
			(dest.exists && (!dest.acl.Deletable || !dest.acl.Writable)) {
			return nil, unix.EACCES
		}
		return nil, unix.Renameat(fd, t.name, int(dest.parent.Fd()), dest.name)
	}
	if op != 'O' || flags&^byte(63) != 0 {
		return nil, unix.EINVAL
	}
	mode := unix.O_CLOEXEC | unix.O_NOFOLLOW | unix.O_NONBLOCK
	if !t.exists {
		if flags&diskCreate == 0 {
			return nil, unix.ENOENT
		}
		if !d.write || !d.acl(ctx, filepath.Dir(t.path)).Writable {
			return nil, unix.EACCES
		}
		if flags&diskDirectory != 0 {
			if err := unix.Mkdirat(fd, t.name, 0770); err != nil {
				return nil, err
			}
		} else {
			mode |= unix.O_CREAT | unix.O_EXCL
		}
	} else if flags&diskExclusive != 0 {
		return nil, unix.EEXIST
	}
	if flags&diskDirectory != 0 {
		mode |= unix.O_DIRECTORY
	} else if flags&(diskWrite|diskReadWrite|diskTruncate) != 0 {
		if !d.write || (t.exists && !t.acl.Writable) {
			return nil, unix.EACCES
		}
		if flags&diskReadWrite != 0 {
			mode |= unix.O_RDWR
		} else {
			mode |= unix.O_WRONLY
		}
	}
	opened, err := unix.Openat(fd, t.name, mode, 0660)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(opened), t.name)
	var st unix.Stat_t
	if unix.Fstat(opened, &st) != nil || (st.Mode&unix.S_IFMT != unix.S_IFDIR && (st.Mode&unix.S_IFMT != unix.S_IFREG || st.Nlink != 1)) {
		f.Close()
		return nil, unix.EACCES
	}
	if flags&diskTruncate != 0 {
		if err = f.Truncate(0); err != nil {
			f.Close()
			return nil, err
		}
	}
	return f, nil
}

func (d *mappedDisk) serve(ctx context.Context, c *net.UnixConn) {
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	b := make([]byte, 16384)
	n, err := c.Read(b)
	if err != nil || n < 4 || n == len(b) || b[n-1] != 0 {
		return
	}
	from, to, ok := strings.Cut(string(b[2:n-1]), "\x00")
	if !ok {
		return
	}
	file, err := d.operate(ctx, b[0], b[1], from, to)
	var rights []byte
	var code unix.Errno
	if err != nil {
		if !errors.As(err, &code) || code > 255 {
			code = unix.EACCES
		}
	} else if file != nil {
		defer file.Close()
		rights = unix.UnixRights(int(file.Fd()))
	}
	_, _, _ = c.WriteMsgUnix([]byte{byte(code)}, rights, nil)
}

func (d *mappedDisk) listen(ctx context.Context) (string, func(), error) {
	dir, err := os.MkdirTemp("", "rd-map-")
	if err != nil {
		return "", nil, err
	}
	path := filepath.Join(dir, "drive.sock")
	l, err := net.ListenUnix("unixpacket", &net.UnixAddr{Name: path, Net: "unixpacket"})
	if err != nil {
		os.Remove(dir)
		return "", nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			conn, err := l.AcceptUnix()
			if err != nil {
				return
			}
			d.serve(ctx, conn)
		}
	}()
	return path, func() { cancel(); l.Close(); <-done; os.Remove(dir) }, nil
}
