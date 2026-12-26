package views

import (
	"context"
	"errors"
	"testing"
)

func TestReadObjectDetailsTABLAndEnrichment(t *testing.T) {
	ctx := context.Background()
	read := func(_ context.Context, _ Profile, tool string, args map[string]any) (map[string]any, error) {
		switch tool {
		case "sap_read_ddic":
			return map[string]any{
				"name": "ZTAB_ORDER", "type": "TABL", "packageName": "ZPKG", "description": "Orders",
				"tables": map[string]any{
					"DD02V": []any{map[string]any{"TABCLASS": "TRANSP", "CONTFLAG": "A", "DDTEXT": "Orders"}},
					"DD03P": []any{
						map[string]any{"FIELDNAME": "ORDER_ID", "KEYFLAG": "X", "ROLLNAME": "ZDE_ORDER"},
						map[string]any{"FIELDNAME": ".INCLUDE", "PRECFIELD": "ZST_AUDIT"},
					},
				},
			}, nil
		case "sap_table_definition":
			return map[string]any{
				"name": "ZTAB_ORDER",
				"fields": []any{
					map[string]any{"fieldname": "ORDER_ID", "datatype": "CHAR", "leng": 10, "keyflag": "X", "description": "Order ID", "domname": "ZDO_ORD"},
				},
			}, nil
		}
		return nil, errors.New("unexpected tool " + tool)
	}
	det, err := ReadObjectDetails(ctx, read, Profile{}, "TABLE", "ztab_order", "")
	if err != nil {
		t.Fatalf("ReadObjectDetails: %v", err)
	}
	if det.Ddic == nil || det.Ddic.Kind != "TABL" || len(det.Ddic.Components) != 2 {
		t.Fatalf("unexpected ddic: %+v", det.Ddic)
	}
	c0 := det.Ddic.Components[0]
	if !c0.IsKey || c0.DataType != "CHAR" || c0.Length == nil || *c0.Length != 10 || c0.DomainName != "ZDO_ORD" {
		t.Fatalf("enrichment failed: %+v", c0)
	}
	if !det.Ddic.Components[1].IsInclude || det.Ddic.Components[1].TypeTarget == nil || det.Ddic.Components[1].TypeTarget.Name != "ZST_AUDIT" {
		t.Fatalf("include component mismatch: %+v", det.Ddic.Components[1])
	}
}

func TestReadObjectDetailsTypesAndFallbacks(t *testing.T) {
	ctx := context.Background()
	t.Run("MSAG", func(t *testing.T) {
		read := func(_ context.Context, _ Profile, _ string, _ map[string]any) (map[string]any, error) {
			return map[string]any{"name": "ZMSG", "type": "MSAG", "language": "R", "messages": []any{map[string]any{"number": "001", "text": "Hello"}}}, nil
		}
		det, err := ReadObjectDetails(ctx, read, Profile{}, "MSAG", "ZMSG", "R")
		if err != nil || len(det.Sections) != 1 || len(det.Sections[0].Entries) != 1 {
			t.Fatalf("unexpected MSAG result: %+v err=%v", det, err)
		}
		if _, err := ReadObjectDetails(ctx, read, Profile{}, "MSAG", "ZMSG", "RU"); err == nil {
			t.Fatal("expected invalid language error")
		}
	})
	t.Run("DTEL domain enrichment", func(t *testing.T) {
		read := func(_ context.Context, _ Profile, _ string, args map[string]any) (map[string]any, error) {
			if args["type"] == "DTEL" {
				return map[string]any{"name": "ZDE_X", "type": "DTEL", "tables": map[string]any{"DD04V": []any{map[string]any{"DOMNAME": "ZDO_X", "SCRTEXT_S": "Short"}}}}, nil
			}
			return map[string]any{"name": "ZDO_X", "type": "DOMA", "tables": map[string]any{"DD01V": []any{map[string]any{"DATATYPE": "NUMC", "LENG": "8"}}}}, nil
		}
		det, err := ReadObjectDetails(ctx, read, Profile{}, "DTEL", "ZDE_X", "")
		if err != nil || det.Ddic.DataElement.DataType != "NUMC" || *det.Ddic.DataElement.Length != 8 {
			t.Fatalf("DTEL enrichment failed: %+v err=%v", det, err)
		}
	})
	t.Run("TABL fallback to STRUCTURE on INVALID_DDIC_KIND", func(t *testing.T) {
		read := func(_ context.Context, _ Profile, _ string, args map[string]any) (map[string]any, error) {
			if args["type"] == "TABL" {
				return nil, &SAPError{SAPCode: "INVALID_DDIC_KIND", Message: "is structure"}
			}
			return map[string]any{"name": "ZST_A", "type": "STRUCTURE", "components": []any{map[string]any{"name": "F1", "kind": "dataElement", "type": "ZDE_1", "dataType": "CHAR", "description": "Field"}}}, nil
		}
		det, err := ReadObjectDetails(ctx, read, Profile{}, "TABL", "ZST_A", "")
		if err != nil || det.Type != "STRUCTURE" || det.Ddic.Kind != "STRU" {
			t.Fatalf("fallback failed: %+v err=%v", det, err)
		}
	})
	t.Run("DOMA fixed values and TTYP", func(t *testing.T) {
		read := func(_ context.Context, _ Profile, _ string, args map[string]any) (map[string]any, error) {
			if args["type"] == "DOMA" {
				return map[string]any{"name": "ZDO_S", "type": "DOMA", "tables": map[string]any{"DD01V": []any{map[string]any{"DATATYPE": "CHAR", "LENG": "1"}}, "DD07V": []any{map[string]any{"DOMVALUE_L": "A", "DOMVALUE_H": "A", "DDTEXT": "Active"}}}}, nil
			}
			return map[string]any{"name": "ZTT_S", "type": "TTYP", "tables": map[string]any{"DD40V": []any{map[string]any{"ROWTYPE": "ZST_S", "ROWKIND": "S", "ACCESSMODE": "T"}}, "DD42V": []any{map[string]any{"KEYFIELD": "ID"}}}}, nil
		}
		doma, err := ReadObjectDetails(ctx, read, Profile{}, "DOMA", "ZDO_S", "")
		if err != nil || len(doma.Ddic.Domain.FixedValues) != 1 || doma.Ddic.Domain.FixedValues[0].High != "" {
			t.Fatalf("DOMA failed: %+v err=%v", doma, err)
		}
		ttyp, err := ReadObjectDetails(ctx, read, Profile{}, "TTYP", "ZTT_S", "")
		if err != nil || ttyp.Ddic.TableType.RowTarget == nil || ttyp.Ddic.TableType.RowTarget.Type != "STRU" {
			t.Fatalf("TTYP failed: %+v err=%v", ttyp, err)
		}
	})
}
