package protocol

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"
)

var ErrConnClosed = errors.New("protocol connection closed")

type (
	RequestHandler      func(ctx context.Context, method string, params json.RawMessage) (any, error)
	NotificationHandler func(ctx context.Context, method string, params json.RawMessage)
	ConnOption          func(*Conn)
)

func WithMaxFrameSize(limit int) ConnOption {
	return func(c *Conn) {
		if limit > 0 {
			c.maxFrameSize = limit
		}
	}
}
func WithIDPrefix(prefix string) ConnOption {
	return func(c *Conn) {
		if prefix != "" {
			c.idPrefix = prefix
		}
	}
}

type wireMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *RPCError       `json:"error,omitempty"`
}

type wireOut struct {
	JSONRPC string    `json:"jsonrpc"`
	ID      any       `json:"id,omitempty"`
	Method  string    `json:"method,omitempty"`
	Params  any       `json:"params,omitempty"`
	Result  any       `json:"result,omitempty"`
	Error   *RPCError `json:"error,omitempty"`
}

type rpcResponse struct {
	result json.RawMessage
	err    error
}

type queuedNotification struct {
	ctx    context.Context
	method string
	params json.RawMessage
}

// Conn is a full-duplex, multiplexed NDJSON JSON-RPC 2.0 transport over io.Reader + io.Writer.
type Conn struct {
	r             *bufio.Reader
	w             io.Writer
	maxFrameSize  int
	idPrefix      string
	seq           atomic.Uint64
	writeCh       chan []byte
	writeDone     chan struct{}
	notifCh       chan queuedNotification
	notifDone     chan struct{}
	closed        chan struct{}
	closeOnce     sync.Once
	mu            sync.Mutex
	isClosed      bool
	pending       map[string]chan rpcResponse
	inFlight      map[string]context.CancelFunc
	reqHandlers   map[string]RequestHandler
	notifHandlers map[string]NotificationHandler
	wg            sync.WaitGroup
}

func NewConn(r io.Reader, w io.Writer, opts ...ConnOption) *Conn {
	c := &Conn{
		r: bufio.NewReaderSize(r, 64*1024), w: w, maxFrameSize: MaxFrameSize, idPrefix: "g-",
		writeCh: make(chan []byte, 256), writeDone: make(chan struct{}),
		notifCh: make(chan queuedNotification, 256), notifDone: make(chan struct{}),
		closed: make(chan struct{}), pending: map[string]chan rpcResponse{},
		inFlight: map[string]context.CancelFunc{}, reqHandlers: map[string]RequestHandler{},
		notifHandlers: map[string]NotificationHandler{},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(c)
		}
	}
	go drainLoop(c.writeCh, c.closed, c.writeDone, func(frame []byte) bool {
		if _, err := c.w.Write(frame); err != nil {
			c.closeInternal()
			return false
		}
		return true
	})
	go drainLoop(c.notifCh, c.closed, c.notifDone, func(item queuedNotification) bool {
		c.mu.Lock()
		h := c.notifHandlers[item.method]
		c.mu.Unlock()
		if h != nil {
			h(item.ctx, item.method, item.params)
		}
		return true
	})
	return c
}

func drainLoop[T any](ch <-chan T, closed <-chan struct{}, done chan struct{}, handle func(T) bool) {
	defer close(done)
	for {
		select {
		case v := <-ch:
			if !handle(v) {
				return
			}
		case <-closed:
			for {
				select {
				case v := <-ch:
					if !handle(v) {
						return
					}
				default:
					return
				}
			}
		}
	}
}

func (c *Conn) HandleRequest(method string, h RequestHandler) {
	c.mu.Lock()
	c.reqHandlers[method] = h
	c.mu.Unlock()
}
func (c *Conn) HandleNotification(method string, h NotificationHandler) {
	c.mu.Lock()
	c.notifHandlers[method] = h
	c.mu.Unlock()
}
func (c *Conn) InFlightCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.inFlight)
}

func (c *Conn) enqueueFrame(v wireOut) error {
	v.JSONRPC = JSONRPCVersion
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	select {
	case <-c.closed:
		return ErrConnClosed
	default:
	}
	select {
	case c.writeCh <- buf.Bytes():
		return nil
	case <-c.closed:
		return ErrConnClosed
	}
}

func (c *Conn) Notify(method string, params any) error {
	return c.enqueueFrame(wireOut{Method: method, Params: params})
}

func (c *Conn) Call(ctx context.Context, method string, params any, out any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	id := c.idPrefix + strconv.FormatUint(c.seq.Add(1), 10)
	idKey, ch := normalizeIDKey(json.RawMessage(strconv.Quote(id))), make(chan rpcResponse, 1)
	c.mu.Lock()
	if c.isClosed {
		c.mu.Unlock()
		return ErrConnClosed
	}
	c.pending[idKey] = ch
	c.mu.Unlock()
	dropPending := func() { c.mu.Lock(); delete(c.pending, idKey); c.mu.Unlock() }
	if err := c.enqueueFrame(wireOut{ID: id, Method: method, Params: params}); err != nil {
		dropPending()
		return err
	}
	select {
	case resp := <-ch:
		if resp.err != nil {
			return resp.err
		}
		if out != nil && len(resp.result) > 0 && string(bytes.TrimSpace(resp.result)) != "null" {
			if err := json.Unmarshal(resp.result, out); err != nil {
				return fmt.Errorf("decode %s result: %w", method, err)
			}
		}
		return nil
	case <-ctx.Done():
		dropPending()
		_ = c.Notify("$/cancelRequest", map[string]any{"id": id})
		return ctx.Err()
	case <-c.closed:
		dropPending()
		return ErrConnClosed
	}
}

func (c *Conn) Serve(ctx context.Context) error {
	serveCtx, cancelServe := context.WithCancel(ctx)
	defer func() { cancelServe(); c.cancelAllInFlight(); c.wg.Wait(); _ = c.Close() }()
	for {
		if serveCtx.Err() != nil {
			return serveCtx.Err()
		}
		line, oversized, err := c.readFrame()
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		if oversized {
			_ = c.sendError(json.RawMessage("null"), CodeInvalidRequest, "Frame exceeds maximum allowed size")
			continue
		}
		if line = bytes.TrimSpace(line); len(line) > 0 {
			c.handleLine(serveCtx, line)
		}
	}
}

func (c *Conn) readFrame() ([]byte, bool, error) {
	var buf []byte
	oversized := false
	for {
		frag, err := c.r.ReadSlice('\n')
		if errors.Is(err, bufio.ErrBufferFull) {
			if !oversized {
				if len(buf)+len(frag) > c.maxFrameSize {
					oversized, buf = true, nil
				} else {
					buf = append(buf, frag...)
				}
			}
			continue
		}
		if err != nil && !(errors.Is(err, io.EOF) && (len(buf) > 0 || len(frag) > 0)) {
			return nil, false, err
		}
		frag = bytes.TrimSuffix(frag, []byte("\n"))
		if oversized || len(buf)+len(frag) > c.maxFrameSize {
			return nil, true, nil
		}
		return bytes.TrimSuffix(append(buf, frag...), []byte("\r")), false, nil
	}
}

func (c *Conn) handleLine(ctx context.Context, line []byte) {
	var msg wireMessage
	if err := json.Unmarshal(line, &msg); err != nil {
		_ = c.sendError(json.RawMessage("null"), CodeParseError, "Invalid JSON")
		return
	}
	if msg.JSONRPC != JSONRPCVersion {
		id := json.RawMessage("null")
		if hasID(msg.ID) {
			id = msg.ID
		}
		_ = c.sendError(id, CodeInvalidRequest, "Invalid jsonrpc version")
		return
	}
	if msg.Method != "" {
		if hasID(msg.ID) {
			c.dispatchRequest(ctx, msg)
			return
		}
		if msg.Method == "$/cancelRequest" {
			var p CancelRequestParams
			if json.Unmarshal(msg.Params, &p) == nil && hasID(p.ID) {
				c.mu.Lock()
				cancel := c.inFlight[normalizeIDKey(p.ID)]
				c.mu.Unlock()
				if cancel != nil {
					cancel()
				}
			}
			return
		}
		select {
		case c.notifCh <- queuedNotification{ctx: ctx, method: msg.Method, params: msg.Params}:
		case <-c.closed:
		}
		return
	}
	if hasID(msg.ID) {
		idKey := normalizeIDKey(msg.ID)
		c.mu.Lock()
		ch, ok := c.pending[idKey]
		delete(c.pending, idKey)
		c.mu.Unlock()
		if ok {
			var err error
			if msg.Error != nil {
				err = msg.Error
			}
			ch <- rpcResponse{result: msg.Result, err: err}
		}
		return
	}
	_ = c.sendError(json.RawMessage("null"), CodeInvalidRequest, "Missing method or id")
}

func (c *Conn) dispatchRequest(parentCtx context.Context, msg wireMessage) {
	idCopy := append(json.RawMessage(nil), msg.ID...)
	idKey := normalizeIDKey(idCopy)
	reqCtx, cancel := context.WithCancel(parentCtx)
	c.mu.Lock()
	if c.isClosed {
		c.mu.Unlock()
		cancel()
		return
	}
	c.inFlight[idKey] = cancel
	h := c.reqHandlers[msg.Method]
	c.mu.Unlock()

	c.wg.Add(1)
	go func() {
		defer func() {
			cancel()
			c.mu.Lock()
			delete(c.inFlight, idKey)
			c.mu.Unlock()
			c.wg.Done()
		}()
		if h == nil {
			_ = c.sendError(idCopy, CodeMethodNotFound, fmt.Sprintf("Method not found: %s", msg.Method))
			return
		}
		res, err := h(reqCtx, msg.Method, msg.Params)
		if err != nil {
			var rpcErr *RPCError
			switch {
			case errors.As(err, &rpcErr):
				_ = c.sendError(idCopy, rpcErr.Code, rpcErr.Message)
			case errors.Is(err, context.Canceled) || reqCtx.Err() != nil:
				_ = c.sendError(idCopy, CodeRequestCancelled, "Request cancelled")
			default:
				_ = c.sendError(idCopy, CodeInternalError, err.Error())
			}
			return
		}
		if res == nil {
			res = json.RawMessage("null")
		}
		_ = c.enqueueFrame(wireOut{ID: idCopy, Result: res})
	}()
}

func (c *Conn) sendError(id json.RawMessage, code int, message string) error {
	if len(bytes.TrimSpace(id)) == 0 {
		id = json.RawMessage("null")
	}
	return c.enqueueFrame(wireOut{ID: id, Error: &RPCError{Code: code, Message: message}})
}

func (c *Conn) cancelAllInFlight() {
	c.mu.Lock()
	cancels := make([]context.CancelFunc, 0, len(c.inFlight))
	for _, cancel := range c.inFlight {
		cancels = append(cancels, cancel)
	}
	c.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}

func (c *Conn) closeInternal() {
	c.closeOnce.Do(func() {
		c.mu.Lock()
		pending := c.pending
		c.isClosed, c.pending = true, map[string]chan rpcResponse{}
		c.mu.Unlock()
		c.cancelAllInFlight()
		for _, ch := range pending {
			ch <- rpcResponse{err: ErrConnClosed}
		}
		close(c.closed)
	})
}

func (c *Conn) Close() error { c.closeInternal(); <-c.writeDone; <-c.notifDone; return nil }

func hasID(id json.RawMessage) bool {
	t := bytes.TrimSpace(id)
	return len(t) > 0 && !bytes.Equal(t, []byte("null"))
}

func normalizeIDKey(id json.RawMessage) string {
	trimmed := bytes.TrimSpace(id)
	var s string
	if json.Unmarshal(trimmed, &s) == nil {
		return "s:" + s
	}
	var n json.Number
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if dec.Decode(&n) == nil {
		return "n:" + n.String()
	}
	return "r:" + string(trimmed)
}
