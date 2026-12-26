package gitworktree

type PackageFolder struct {
	PackageName    string `json:"packageName"`
	RelDir         string `json:"relDir"`
	ManifestPath   string `json:"manifestPath"`
	Description    string `json:"description,omitempty"`
	SuperPackage   string `json:"superPackage,omitempty"`
	TransportLayer string `json:"transportLayer,omitempty"`
	ParseError     string `json:"parseError,omitempty"`
}

type PackageFolderScan struct {
	FolderLogic    string                    `json:"folderLogic"`
	Enabled        bool                      `json:"enabled"`
	StartingFolder string                    `json:"startingFolder"`
	Packages       []PackageFolder           `json:"packages"`
	Warnings       []string                  `json:"warnings,omitempty"`
	Errors         []string                  `json:"errors,omitempty"`
	ByPackage      map[string]*PackageFolder `json:"-"`
	ByDir          map[string]*PackageFolder `json:"-"`
	ByManifestPath map[string]*PackageFolder `json:"-"`
}
