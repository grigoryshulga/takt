package agentmcp

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sap-ade-sidecar/internal/agentmcp/skillsbundle"
	"strings"
)

const (
	EnvSkillsDir           = "SAP_ADE_SKILLS_DIR"
	SkillsManifestFilename = "skills-manifest.json"
	SkillsFormatVersion    = 1
	SkillsURIScheme        = "skill://takt"
	LegacySkillsURIScheme  = "skill://sap-ade"
	CodeResourceNotFound   = -32002
)

var (
	skillSlugRegexp        = regexp.MustCompile(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`)
	ErrResourceNotFound    = errors.New("resource not found")
	skillMimeByExt         = map[string]string{".md": "text/markdown", ".json": "application/json", ".yaml": "application/yaml", ".yml": "application/yaml"}
	legacySkillSlugAliases = map[string]string{"sap-ade-workflow": "takt-workflow", "abap-coding": "takt-abap-coding", "abap-atc-fix": "takt-atc-fix", "abap-investigation": "takt-investigation", "sap-data-explorer": "takt-data-explorer"}
)

type SkillsManifest struct {
	FormatVersion int             `json:"format_version"`
	Version       string          `json:"version"`
	URIScheme     string          `json:"uri_scheme"`
	BundleSHA256  string          `json:"bundle_sha256"`
	Skills        []SkillManifest `json:"skills"`
}
type SkillManifest struct {
	Slug, URI, Name, Description string
	Files                        []SkillFileManifest
}
type SkillFileManifest struct {
	Path, URI, MimeType, SHA256 string
	Bytes                       int64
}
type ResourceDescriptor struct {
	URI         string         `json:"uri"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	MimeType    string         `json:"mimeType,omitempty"`
	Size        int64          `json:"size,omitempty"`
	Meta        map[string]any `json:"_meta,omitempty"`
}
type ResourceTemplateDescriptor struct {
	URITemplate string `json:"uriTemplate"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	MimeType    string `json:"mimeType,omitempty"`
}
type ResourceContents struct {
	URI      string         `json:"uri"`
	MimeType string         `json:"mimeType,omitempty"`
	Text     string         `json:"text"`
	Meta     map[string]any `json:"_meta,omitempty"`
}
type ReadResourceResult struct {
	Contents []ResourceContents `json:"contents"`
}
type skillResourceEntry struct {
	descriptor ResourceDescriptor
	text       string
}
type SkillsCatalog struct {
	source, warning string
	manifest        SkillsManifest
	resources       []ResourceDescriptor
	byURI           map[string]skillResourceEntry
}

func (c *SkillsCatalog) Source() string           { return derefOr(c, SkillsCatalog{}).source }
func (c *SkillsCatalog) Warning() string          { return derefOr(c, SkillsCatalog{}).warning }
func (c *SkillsCatalog) Manifest() SkillsManifest { return derefOr(c, SkillsCatalog{}).manifest }
func (c *SkillsCatalog) SkillCount() int          { return len(derefOr(c, SkillsCatalog{}).manifest.Skills) }
func (c *SkillsCatalog) FileCount() int           { return len(derefOr(c, SkillsCatalog{}).resources) }
func (c *SkillsCatalog) ReadResource(uri string) (ReadResourceResult, error) {
	t := trim(uri)
	if t == "" {
		return ReadResourceResult{}, errors.New("uri is required")
	}
	if c == nil || strings.Contains(t, "..") || strings.ContainsAny(t, "\\\x00") {
		return ReadResourceResult{}, ErrResourceNotFound
	}
	if e, ok := c.byURI[t]; ok {
		return ReadResourceResult{[]ResourceContents{{URI: e.descriptor.URI, MimeType: e.descriptor.MimeType, Text: e.text}}}, nil
	}
	if rest, ok := strings.CutPrefix(t, LegacySkillsURIScheme+"/"); ok {
		if oldSlug, sub, hasSub := strings.Cut(rest, "/"); legacySkillSlugAliases[oldSlug] != "" {
			if e, ok := c.byURI[SkillsURIScheme+"/"+legacySkillSlugAliases[oldSlug]+pick(hasSub, "/"+sub, "")]; ok {
				return ReadResourceResult{[]ResourceContents{{URI: t, MimeType: e.descriptor.MimeType, Text: e.text, Meta: jObj{"canonicalUri": e.descriptor.URI, "deprecatedAlias": true}}}}, nil
			}
		}
	}
	return ReadResourceResult{}, ErrResourceNotFound
}
func LoadEmbeddedSkills() (*SkillsCatalog, error) {
	return loadSkills("embedded", true, func(rel string) ([]byte, error) { return fs.ReadFile(skillsbundle.FS, rel) })
}
func LoadSkillsFromDir(dir string) (*SkillsCatalog, error) {
	abs, err := filepath.Abs(trim(dir))
	if err != nil || trim(dir) == "" {
		return nil, errors.New("skills directory path is empty or invalid")
	}
	if info, err := os.Lstat(abs); err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return nil, fmt.Errorf("skills path must be a non-symlink directory: %s", abs)
	}
	realRoot, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(realRoot)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return loadSkills("override:"+realRoot, false, func(rel string) ([]byte, error) {
		if !ValidRelativePath(rel, 512) {
			return nil, fmt.Errorf("invalid relative skill path %q", rel)
		}
		for cur, parts := "", strings.Split(rel, "/"); len(parts) > 0; parts = parts[1:] {
			cur = strings.TrimPrefix(cur+"/"+parts[0], "/")
			if st, err := root.Lstat(cur); err != nil || st.Mode()&os.ModeSymlink != 0 || (len(parts) == 1 && !st.Mode().IsRegular()) {
				return nil, fmt.Errorf("invalid or symlink skill path: %s", rel)
			}
		}
		return root.ReadFile(rel)
	})
}
func ResolveSkillsCatalog(explicitDir string) (*SkillsCatalog, error) {
	override := cmp.Or(trim(explicitDir), trim(os.Getenv(EnvSkillsDir)))
	if override == "" {
		return LoadEmbeddedSkills()
	}
	cat, err := LoadSkillsFromDir(override)
	if err == nil {
		return cat, nil
	}
	fb, embErr := LoadEmbeddedSkills()
	if embErr != nil {
		return nil, fmt.Errorf("override skills dir %q failed (%v) and embedded fallback failed: %w", override, err, embErr)
	}
	fb.warning = fmt.Sprintf("SAP_ADE_SKILLS_DIR (%s) invalid, fell back to embedded skills bundle: %v", override, err)
	return fb, nil
}
func loadSkills(source string, verify bool, readFile func(string) ([]byte, error)) (*SkillsCatalog, error) {
	raw, err := readFile(SkillsManifestFilename)
	var m SkillsManifest
	if err != nil || json.Unmarshal(raw, &m) != nil || m.FormatVersion != SkillsFormatVersion || m.URIScheme != SkillsURIScheme || trim(m.Version) == "" || len(m.Skills) == 0 {
		return nil, cmp.Or(err, errors.New("invalid skills manifest"))
	}
	seenS, seenU, seenP, resources, byURI, hasher := map[string]bool{}, map[string]bool{}, map[string]bool{}, make([]ResourceDescriptor, 0, len(m.Skills)*4), map[string]skillResourceEntry{}, sha256.New()
	for _, sk := range m.Skills {
		skillURI, prefix := SkillsURIScheme+"/"+sk.Slug, "skills/"+sk.Slug+"/"
		if !skillSlugRegexp.MatchString(sk.Slug) || seenS[sk.Slug] || sk.URI != skillURI || len(sk.Files) == 0 {
			return nil, fmt.Errorf("invalid or duplicate skill %q", sk.Slug)
		}
		seenS[sk.Slug] = true
		for _, f := range sk.Files {
			relInside := strings.TrimPrefix(f.Path, prefix)
			if !ValidRelativePath(f.Path, 512) || !strings.HasPrefix(f.Path, prefix) || seenP[f.Path] || f.URI != skillURI+pick(relInside != "SKILL.md", "/"+relInside, "") || seenU[f.URI] {
				return nil, fmt.Errorf("invalid or duplicate skill resource %q", f.Path)
			}
			seenP[f.Path], seenU[f.URI] = true, true
			data, err := readFile(f.Path)
			if err != nil {
				return nil, fmt.Errorf("read skill file %q: %w", f.Path, err)
			}
			if verify {
				sum := sha256.Sum256(data)
				sumHex := hex.EncodeToString(sum[:])
				if int64(len(data)) != f.Bytes || sumHex != f.SHA256 {
					return nil, fmt.Errorf("integrity mismatch for %q", f.Path)
				}
				hasher.Write([]byte(f.Path + "\x00" + sumHex + "\n"))
			}
			mt := cmp.Or(trim(f.MimeType), skillMimeByExt[strings.ToLower(path.Ext(f.Path))], "text/plain")
			d := ResourceDescriptor{URI: f.URI, Name: pick(relInside == "SKILL.md", cmp.Or(sk.Name, sk.Slug), sk.Slug+"/"+relInside), Description: pick(relInside == "SKILL.md", sk.Description, fmt.Sprintf("Skill %s resource: %s", sk.Slug, relInside)), MimeType: mt, Size: int64(len(data))}
			resources, byURI[f.URI] = append(resources, d), skillResourceEntry{d, string(data)}
		}
	}
	if verify && m.BundleSHA256 != hex.EncodeToString(hasher.Sum(nil)) {
		return nil, errors.New("bundle_sha256 mismatch")
	}
	return &SkillsCatalog{source: source, manifest: m, resources: resources, byURI: byURI}, nil
}
