package abap

import (
	"strings"
	"testing"
)

func TestBuildClassShellAndEmptyShells(t *testing.T) {
	t.Parallel()
	full := "CLASS zcl_factory DEFINITION PUBLIC FINAL CREATE PRIVATE.\n  PUBLIC SECTION.\n    INTERFACES zif_factory_api.\n    CLASS-METHODS get_instance RETURNING VALUE(ro_inst) TYPE REF TO zcl_factory.\n    METHODS create_product RETURNING VALUE(ro_prod) TYPE REF TO zcl_product.\n  PROTECTED SECTION.\n    METHODS on_created IMPORTING io_prod TYPE REF TO zcl_product.\n  PRIVATE SECTION.\n    CLASS-DATA go_instance TYPE REF TO zcl_factory.\n    METHODS validate_product IMPORTING io_prod TYPE REF TO zcl_product.\nENDCLASS.\nCLASS zcl_factory IMPLEMENTATION.\n  METHOD get_instance.\n    go_instance = NEW zcl_factory( ).\n  ENDMETHOD.\n  METHOD create_product.\n    ro_prod = NEW zcl_product( io_factory = me ).\n    ro_prod->register_in_factory( ).\n  ENDMETHOD.\n  METHOD zif_factory_api~make_default.\n    ro_prod = create_product( ).\n  ENDMETHOD.\n  METHOD on_created.\n    io_prod->notify_peer( ).\n  ENDMETHOD.\n  METHOD validate_product.\n    ASSERT io_prod->is_ready( ) = abap_true.\n  ENDMETHOD.\nENDCLASS."
	sh, err := BuildClassShell(full)
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{"CLASS zcl_factory DEFINITION PUBLIC FINAL CREATE PRIVATE.", "INTERFACES zif_factory_api.", "PROTECTED SECTION.", "PRIVATE SECTION.", "METHOD get_instance.\n  ENDMETHOD.", "METHOD zif_factory_api~make_default.\n  ENDMETHOD."} {
		if !strings.Contains(sh, w) {
			t.Errorf("shell missing %q:\n%s", w, sh)
		}
	}
	for _, f := range []string{"register_in_factory", "notify_peer", "is_ready", "NEW zcl_product", "go_instance = NEW"} {
		if strings.Contains(sh, f) {
			t.Errorf("shell leaked %q", f)
		}
	}

	absSrc := "CLASS zcl_base DEFINITION PUBLIC ABSTRACT CREATE PROTECTED.\n  PUBLIC SECTION.\n    METHODS get_kind ABSTRACT RETURNING VALUE(rv_kind) TYPE string.\n    METHODS ping.\nENDCLASS.\nCLASS zcl_base IMPLEMENTATION.\n  METHOD ping.\n    zcl_factory=>log( 'ping' ).\n  ENDMETHOD.\nENDCLASS."
	if ash, err := BuildClassShell(absSrc); err != nil || !strings.Contains(ash, "METHODS get_kind ABSTRACT") || strings.Contains(ash, "METHOD get_kind.") || !strings.Contains(ash, "METHOD ping.\n  ENDMETHOD.") || strings.Contains(ash, "zcl_factory=>log") {
		t.Fatalf("abstract shell mismatch: err=%v\n%s", err, ash)
	}

	stripSrc := "CLASS zcl_impl DEFINITION PUBLIC FINAL CREATE PUBLIC.\n  PUBLIC SECTION.\n    TYPES ty_status TYPE c LENGTH 10.\n    INTERFACES: zif_keep,\n                zif_factory_api.\n    ALIASES: keep_op FOR zif_keep~op,\n             make_it FOR zif_factory_api~make.\n    METHODS helper RETURNING VALUE(rv_status) TYPE ty_status.\nENDCLASS.\nCLASS zcl_impl IMPLEMENTATION.\n  METHOD zif_keep~op.\n    DATA(lv_x) = 1.\n  ENDMETHOD.\n  METHOD make_it.\n    zcl_other=>run( ).\n  ENDMETHOD.\n  METHOD zif_factory_api~close.\n    zcl_other=>stop( ).\n  ENDMETHOD.\n  METHOD helper.\n    rv_status = 'OK'.\n  ENDMETHOD.\nENDCLASS."
	ssh, err := BuildClassShell(stripSrc, ClassShellOptions{StripInterfaces: []string{"ZIF_FACTORY_API"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{"TYPES ty_status TYPE c LENGTH 10.", "INTERFACES: zif_keep.", "ALIASES: keep_op FOR zif_keep~op.", "METHOD zif_keep~op.\n  ENDMETHOD.", "METHOD helper.\n  ENDMETHOD."} {
		if !strings.Contains(ssh, w) {
			t.Errorf("stripped shell missing %q:\n%s", w, ssh)
		}
	}
	for _, f := range []string{"zif_factory_api", "make_it", "zcl_other"} {
		if strings.Contains(strings.ToLower(ssh), f) {
			t.Errorf("stripped shell leaked %q", f)
		}
	}

	compact := "CLASS zcl_one DEFINITION PUBLIC. PUBLIC SECTION. METHODS m. ENDCLASS. CLASS zcl_one IMPLEMENTATION. METHOD m. zcl_two=>call( ). ENDMETHOD. ENDCLASS."
	if csh, err := BuildClassShell(compact); err != nil || strings.Contains(csh, "zcl_two=>call") || !strings.Contains(csh, "METHOD m.\n  ENDMETHOD.") {
		t.Fatalf("compact shell=%q err=%v", csh, err)
	}
	for _, bad := range []string{"", "INTERFACE zif_only PUBLIC. ENDINTERFACE.", "CLASS zcl_no_impl DEFINITION PUBLIC. ENDCLASS.", "CLASS zcl_u DEFINITION PUBLIC. ENDCLASS. CLASS zcl_u IMPLEMENTATION. METHOD m. ENDCLASS.", "CLASS zcl_a DEFINITION PUBLIC. ENDCLASS. CLASS zcl_b IMPLEMENTATION. ENDCLASS."} {
		if _, err := BuildClassShell(bad); err == nil {
			t.Errorf("expected error for %q", bad)
		}
	}

	if s, ok := BuildEmptyObjectShell("INTF", "ZIF_API"); !ok || !strings.Contains(s, "INTERFACE zif_api PUBLIC.") {
		t.Fatalf("INTF shell=%q %v", s, ok)
	}
	if s, ok := BuildEmptyObjectShell("CLAS", "ZCL_F"); !ok || !strings.Contains(s, "CLASS zcl_f DEFINITION PUBLIC.") {
		t.Fatalf("CLAS shell=%q %v", s, ok)
	}
	if _, ok := BuildEmptyObjectShell("REPORT", "ZREP"); ok {
		t.Fatal("REPORT should be unsupported")
	}
	if !SourceReferencesInterfaceStaticMember("DATA lv TYPE zif_api=>ty_id.", []string{"ZIF_API"}) ||
		SourceReferencesInterfaceStaticMember("DATA lo TYPE REF TO zif_api. \" zif_api=>comment", []string{"ZIF_API"}) {
		t.Fatal("SourceReferencesInterfaceStaticMember mismatch")
	}
}
