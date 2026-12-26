package protocol

import (
	"slices"
	"sort"
	"strings"
)

const (
	AccessReadOnly = "read-only"
	AccessOperate  = "operate"
)

var (
	defaultManifestEntries []RpcManifestEntry
	defaultManifestIndex   map[string]RpcManifestEntry
)

const (
	readOnlyMethods = `
sap.atc.check sap.atc.variants sap.audit.list sap.binding.get sap.bindings.summary
sap.bridge.status sap.bugReports.checkGlab sap.bugReports.get sap.bugReports.list
sap.classOverview sap.collisions sap.compare.envs sap.context sap.context.read
sap.dataset.aggregate sap.dataset.distinct sap.dataset.export sap.dataset.meta sap.dataset.page
sap.diff.readSnapshot sap.dumps.list sap.dumps.read sap.jobs.list sap.local.list
sap.local.objectChanges sap.local.uncommitted sap.locks.status sap.navigation.outline
sap.navigation.resolve sap.navigation.typeMetadata sap.objectDetails sap.package.info
sap.pr.activity sap.pr.diff sap.pr.diffFileContents sap.pr.get sap.pr.list
sap.repository.children sap.repository.search sap.repository.source sap.settings
sap.settingsBranches sap.sourceSearch sap.sync.exportSnapshot sap.table.data sap.transport
sap.transport.importHistory sap.transportOptions sap.transportPackages sap.transports.inspect
sap.transports.search sap.transports.trackerGet sap.transports.trackerList
sap.transports.trackerScopes sap.whereUsed sap.workspacePackages`

	operateStatefulMethods = `
sap.pr.acceptSapState sap.pr.merge sap.pr.reconcile sap.pr.resumeMerge`

	operateStandardMethods = `
sap.attach sap.binding.assignOwner sap.binding.set sap.bindTransport sap.bridge.prepareInstall
sap.bugReports.confirm sap.bugReports.reject sap.checkoutClass sap.createTransport
sap.local.format sap.navigation.take sap.package.change sap.pr.close sap.pr.comment
sap.pr.postAtcRerun sap.pr.recheck sap.pr.replyThread sap.pr.resolveThread sap.pr.submitReview
sap.pr.syncBaseline sap.pr.update sap.refreshPackageTransport sap.repository.checkout
sap.repository.openSource sap.settingsCatalog sap.settingsDeleteEnvironment
sap.settingsDeleteProfile sap.settingsDetach sap.settingsDuplicateProfile sap.settingsImport
sap.settingsSaveEnvironment sap.settingsSaveProfile sap.settingsSetAdapter
sap.settingsSetAgentMcp sap.settingsSetBugReporting sap.settingsSetDefault
sap.settingsSetPrWritingStyle sap.settingsTest sap.sync.importSnapshot
sap.transports.trackerCreate sap.unbindTransport sap.unit.run`
)

func init() {
	groups := []struct {
		list     string
		access   string
		stateful bool
	}{
		{readOnlyMethods, AccessReadOnly, false},
		{operateStatefulMethods, AccessOperate, true},
		{operateStandardMethods, AccessOperate, false},
	}
	defaultManifestEntries = make([]RpcManifestEntry, 0, 104)
	defaultManifestIndex = make(map[string]RpcManifestEntry, 104)
	for _, g := range groups {
		for _, m := range strings.Fields(g.list) {
			entry := RpcManifestEntry{Method: m, Access: g.access, Stateful: g.stateful}
			defaultManifestEntries = append(defaultManifestEntries, entry)
			defaultManifestIndex[m] = entry
		}
	}
	sort.Slice(defaultManifestEntries, func(i, j int) bool {
		return defaultManifestEntries[i].Method < defaultManifestEntries[j].Method
	})
}

// DefaultRPCManifest returns a fresh copy of the core RPC manifest, sorted by method name.
func DefaultRPCManifest() []RpcManifestEntry { return slices.Clone(defaultManifestEntries) }

// LookupRPCManifest looks up a core RPC method in the default manifest.
func LookupRPCManifest(method string) (RpcManifestEntry, bool) {
	entry, ok := defaultManifestIndex[method]
	return entry, ok
}
