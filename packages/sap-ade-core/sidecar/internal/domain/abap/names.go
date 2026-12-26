package abap

import (
	"cmp"
	"errors"
	"regexp"
	"slices"
	"strings"
)

const (
	namespacePattern  = `/[A-Z0-9_]+/`
	identifierPattern = `[A-Z_][A-Z0-9_]*`
	customerPattern   = `(?:[ZY][A-Z0-9_]*|` + namespacePattern + `[A-Z0-9_]+)`
	ObjectIdentifier  = `(?:` + namespacePattern + `)?[A-Z0-9_]+`
	MethodIdentifier  = `(?:` + identifierPattern + `(?:~` + identifierPattern + `)?|` + namespacePattern + identifierPattern + `~` + identifierPattern + `)`
)

var (
	CustomerName         = regexp.MustCompile(`^` + customerPattern + `$`)
	MethodName           = regexp.MustCompile(`^` + MethodIdentifier + `$`)
	SourceObject         = regexp.MustCompile(`^(REPORT|INCLUDE|INTERFACE|CLASS|FUNCTION):(` + customerPattern + `)$`)
	ReadableSourceObject = regexp.MustCompile(`^(REPORT|INCLUDE|INTERFACE|CLASS|FUNCTION):(` + ObjectIdentifier + `)$`)
	namespaceEntryRe     = regexp.MustCompile(`(?i)^/[A-Z0-9_]{1,30}/$`)
	intfPoolIncludeRe    = regexp.MustCompile(`^((?:/[A-Z0-9_]+/)?[A-Z0-9_]+)=+(IP|IU)$`)
	classPoolIncludeRe   = regexp.MustCompile(`^((?:/[A-Z0-9_]+/)?[A-Z0-9_]+)=+(CP|CU|CO|CI|CCAU|CCDEF|CCIMP|CCMAC|CM[0-9A-Z]{3}|CT|CL|CS|CB|E|FT|XT|[0-9]{2,})$`)
	poolOverrideTypes    = wordSet(`PROG PROGRAM REPORT REPS INCL INCLUDE CINC CPUB CPRO CPRI CLSD METH CLAS CLASS`)
	normTargetTypeMap    = map[string]string{"CLASS": "CLAS", "CLAS": "CLAS", "INTERFACE": "INTF", "INTF": "INTF", "REPORT": "PROG", "PROGRAM": "PROG", "PROG": "PROG", "INCLUDE": "INCL", "INCL": "INCL"}
)

type (
	ParsedProgramName struct {
		Raw, BaseName, ObjectType, Suffix string
		IsInclude, IsMainPool             bool
	}
	NormalizedObjectTarget struct{ ObjectType, ObjectName, Include string }
	NamespaceProfile       struct {
		Verification      string   `json:"verification,omitempty"`
		AllowedNamespaces []string `json:"allowedNamespaces,omitempty"`
	}
	ToolSchema struct {
		Name, PkgPattern string
		HasSuperPkg      bool
	}
)

func ParseProgramIncludeName(raw string) ParsedProgramName {
	if u := strings.ToUpper(strings.TrimSpace(raw)); strings.Contains(u, "=") {
		if m := intfPoolIncludeRe.FindStringSubmatch(u); m != nil {
			return ParsedProgramName{u, m[1], "INTF", m[2], true, m[2] == "IP"}
		}
		if m := classPoolIncludeRe.FindStringSubmatch(u); m != nil {
			return ParsedProgramName{u, m[1], "CLAS", m[2], true, m[2] == "CP"}
		}
	} else {
		return ParsedProgramName{Raw: u, BaseName: u}
	}
	u := strings.ToUpper(strings.TrimSpace(raw))
	return ParsedProgramName{Raw: u, BaseName: u}
}

func NormalizeObjectTarget(objType, objName, include string) NormalizedObjectTarget {
	rawType := strings.ToUpper(strings.TrimSpace(objType))
	pName, pInc := ParseProgramIncludeName(objName), ParseProgramIncludeName(include)
	pick, inferredType, derivedInc := pName, "", ""
	if pName.BaseName == "" && pInc.Raw != "" {
		pick = pInc
	}
	name := pick.BaseName
	if pick.IsInclude {
		inferredType = pick.ObjectType
		if !pick.IsMainPool {
			derivedInc = pick.Raw
		}
	}
	if inferredType == "" && pInc.IsInclude && (name == "" || pInc.BaseName == name) {
		inferredType = pInc.ObjectType
	}
	finalType := cmp.Or(normTargetTypeMap[rawType], rawType)
	if inferredType != "" && (rawType == "" || inSet(poolOverrideTypes, rawType) || ((rawType == "INTF" || rawType == "INTERFACE") && inferredType == "INTF")) {
		finalType = inferredType
	}
	finalInc := ""
	if pInc.Raw != "" && pInc.Raw != name && !(pInc.IsMainPool && pInc.BaseName == name) {
		finalInc = pInc.Raw
	} else if pInc.Raw == "" && derivedInc != "" && derivedInc != name {
		finalInc = derivedInc
	}
	return NormalizedObjectTarget{finalType, name, finalInc}
}

func AbapFileName(name string) string { return strings.ReplaceAll(strings.ToLower(name), "/", "#") }
func NamespacePrefix(name string) string {
	if strings.HasPrefix(name, "/") {
		if end := strings.IndexByte(name[1:], '/'); end >= 0 {
			return name[:end+2]
		}
	}
	return ""
}
func NormalizeCustomerNamespaces(values []string) ([]string, error) {
	if len(values) == 0 {
		return []string{}, nil
	}
	errInvalid := errors.New("Укажите пространства имён заказчика в формате /NAMESPACE/.")
	if len(values) > 32 {
		return nil, errInvalid
	}
	out := make([]string, 0, len(values))
	for _, v := range values {
		if t := strings.TrimSpace(v); !namespaceEntryRe.MatchString(t) {
			return nil, errInvalid
		} else {
			out = append(out, strings.ToUpper(t))
		}
	}
	slices.Sort(out)
	return slices.Compact(out), nil
}
func AllowedCustomerNamespaces(profile *NamespaceProfile) ([]string, error) {
	if profile == nil || profile.Verification != "verified" {
		return []string{}, nil
	}
	return NormalizeCustomerNamespaces(profile.AllowedNamespaces)
}
func IsCustomerWriteName(name string, profile *NamespaceProfile) bool {
	if !CustomerName.MatchString(name) {
		return false
	}
	if !strings.HasPrefix(name, "/") {
		return true
	}
	allowed, err := AllowedCustomerNamespaces(profile)
	return NamespacePrefix(name) != "" && err == nil && slices.Contains(allowed, NamespacePrefix(name))
}
func VerifyNamespaceSupport(name string, tools []ToolSchema) error {
	if !strings.HasPrefix(name, "/") {
		return nil
	}
	for _, tool := range tools {
		if tool.Name == "sap_create_package" {
			if tool.HasSuperPkg && tool.PkgPattern != "" {
				if re, err := regexp.Compile(tool.PkgPattern); err == nil && re.MatchString(name) {
					return nil
				}
			}
			break
		}
	}
	return errors.New("Обновите адаптер SAP для записи объектов в пространстве имён заказчика.")
}
