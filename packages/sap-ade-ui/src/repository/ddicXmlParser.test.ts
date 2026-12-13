import { describe, expect, it } from "vite-plus/test";
import { detectLocalDdicKind, parseDdicXml, parseLocalDdicXml } from "./ddicXmlParser";

const SAMPLE_TABL_XML = `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0" serializer="LCL_OBJECT_TABL" serializer_version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
   <DD02V>
    <TABNAME>ZTAKT_ORD_HDR</TABNAME>
    <DDLANGUAGE>E</DDLANGUAGE>
    <TABCLASS>TRANSP</TABCLASS>
    <DDTEXT>Order Header &amp; Metadata</DDTEXT>
    <CONTFLAG>A</CONTFLAG>
   </DD02V>
   <DD03P_TABLE>
    <DD03P>
     <FIELDNAME>ORDER_ID</FIELDNAME>
     <KEYFLAG>X</KEYFLAG>
     <ROLLNAME>ZDE_ORDER_ID</ROLLNAME>
     <DATATYPE>CHAR</DATATYPE>
     <LENG>000016</LENG>
     <NOTNULL>X</NOTNULL>
     <DDTEXT>Sales order identifier</DDTEXT>
    </DD03P>
    <DD03P>
     <FIELDNAME>STATUS</FIELDNAME>
     <ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME>
     <DATATYPE>CHAR</DATATYPE>
     <LENG>000002</LENG>
     <DDTEXT>Order processing status</DDTEXT>
    </DD03P>
    <DD03P>
     <FIELDNAME>NET_AMOUNT</FIELDNAME>
     <ROLLNAME>ZDE_NET_AMOUNT</ROLLNAME>
     <DATATYPE>DEC</DATATYPE>
     <LENG>000021</LENG>
     <DECIMALS>000007</DECIMALS>
     <DDTEXT>Net order amount</DDTEXT>
    </DD03P>
    <DD03P>
     <FIELDNAME>.INCLUDE</FIELDNAME>
     <PRECFIELD>ZST_AUDIT_FIELDS</PRECFIELD>
     <DDTEXT>Audit timestamps</DDTEXT>
    </DD03P>
   </DD03P_TABLE>
  </asx:values>
 </asx:abap>
</abapGit>`;

const SAMPLE_DTEL_XML = `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0" serializer="LCL_OBJECT_DTEL" serializer_version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
   <DD04V>
    <ROLLNAME>ZDE_ORDER_STATUS</ROLLNAME>
    <DOMNAME>ZDO_ORDER_STATUS</DOMNAME>
    <DATATYPE>CHAR</DATATYPE>
    <LENG>000002</LENG>
    <OUTPUTLEN>000002</OUTPUTLEN>
    <DDTEXT>Order Processing Status</DDTEXT>
    <REPTEXT>Status</REPTEXT>
    <SCRTEXT_S>Status</SCRTEXT_S>
    <SCRTEXT_M>Order Status</SCRTEXT_M>
    <SCRTEXT_L>Order Processing Status</SCRTEXT_L>
    <SHLPNAME>ZSH_ORDER_STATUS</SHLPNAME>
   </DD04V>
  </asx:values>
 </asx:abap>
</abapGit>`;

const SAMPLE_DOMA_XML = `<?xml version="1.0" encoding="utf-8"?>
<abapGit version="v1.0.0" serializer="LCL_OBJECT_DOMA" serializer_version="v1.0.0">
 <asx:abap xmlns:asx="http://www.sap.com/abapxml" version="1.0">
  <asx:values>
   <DD01V>
    <DOMNAME>ZDO_ORDER_STATUS</DOMNAME>
    <DATATYPE>CHAR</DATATYPE>
    <LENG>000002</LENG>
    <OUTPUTLEN>000002</OUTPUTLEN>
    <LOWERCASE>X</LOWERCASE>
    <SIGNFLAG></SIGNFLAG>
    <CONVEXIT>ALPHA</CONVEXIT>
    <ENTITYTAB>ZTAKT_ORD_STAT</ENTITYTAB>
    <DDTEXT>Order Status Domain</DDTEXT>
   </DD01V>
   <DD07V_TAB>
    <DD07V>
     <DOMVALUE_L>01</DOMVALUE_L>
     <DDTEXT>Draft</DDTEXT>
    </DD07V>
    <DD07V>
     <DOMVALUE_L>02</DOMVALUE_L>
     <DDTEXT>Approved</DDTEXT>
    </DD07V>
    <DD07V>
     <DOMVALUE_L>03</DOMVALUE_L>
     <DDTEXT>Released</DDTEXT>
    </DD07V>
   </DD07V_TAB>
  </asx:values>
 </asx:abap>
</abapGit>`;

describe("ddicXmlParser", () => {
  it("detects local DDIC file kinds by abapGit extension", () => {
    expect(detectLocalDdicKind("src/ztakt_ord_hdr.tabl.xml")).toBe("TABL");
    expect(detectLocalDdicKind("src/zde_order_status.dtel.xml")).toBe("DTEL");
    expect(detectLocalDdicKind("src/zdo_order_status.doma.xml")).toBe("DOMA");
    expect(detectLocalDdicKind("src/zcl_order.clas.abap")).toBeNull();
  });

  it("parses .tabl.xml with keys, decimals, XML entities, and .INCLUDE rows", () => {
    const parsed = parseDdicXml(SAMPLE_TABL_XML, "src/ztakt_ord_hdr.tabl.xml");
    expect(parsed.kind).toBe("TABL");
    if (parsed.kind !== "TABL") return;

    expect(parsed.tabName).toBe("ZTAKT_ORD_HDR");
    expect(parsed.description).toBe("Order Header & Metadata");
    expect(parsed.tabClass).toBe("TRANSP");
    expect(parsed.deliveryClass).toBe("A");
    expect(parsed.isTransparentTable).toBe(true);
    expect(parsed.fieldCount).toBe(4);
    expect(parsed.keyCount).toBe(1);

    expect(parsed.fields[0]).toMatchObject({
      fieldName: "ORDER_ID",
      isKey: true,
      rollName: "ZDE_ORDER_ID",
      dataType: "CHAR",
      length: 16,
      notNull: true,
      isInclude: false,
    });
    expect(parsed.fields[2]).toMatchObject({
      fieldName: "NET_AMOUNT",
      dataType: "DEC",
      length: 21,
      decimals: 7,
    });
    expect(parsed.fields[3]).toMatchObject({
      fieldName: ".INCLUDE",
      precField: "ZST_AUDIT_FIELDS",
      isInclude: true,
    });
  });

  it("parses .dtel.xml with domain, labels, and search help", () => {
    const parsed = parseDdicXml(SAMPLE_DTEL_XML);
    expect(parsed.kind).toBe("DTEL");
    if (parsed.kind !== "DTEL") return;

    expect(parsed.rollName).toBe("ZDE_ORDER_STATUS");
    expect(parsed.domainName).toBe("ZDO_ORDER_STATUS");
    expect(parsed.dataType).toBe("CHAR");
    expect(parsed.length).toBe(2);
    expect(parsed.outputLength).toBe(2);
    expect(parsed.searchHelp).toBe("ZSH_ORDER_STATUS");
    expect(parsed.labels).toEqual({
      heading: "Status",
      short: "Status",
      medium: "Order Status",
      long: "Order Processing Status",
    });
  });

  it("parses .doma.xml with flags, value table, and fixed values", () => {
    const parsed = parseDdicXml(SAMPLE_DOMA_XML);
    expect(parsed.kind).toBe("DOMA");
    if (parsed.kind !== "DOMA") return;

    expect(parsed.domainName).toBe("ZDO_ORDER_STATUS");
    expect(parsed.lowercase).toBe(true);
    expect(parsed.signFlag).toBe(false);
    expect(parsed.conversionExit).toBe("ALPHA");
    expect(parsed.valueTable).toBe("ZTAKT_ORD_STAT");
    expect(parsed.fixedValues).toEqual([
      { low: "01", description: "Draft" },
      { low: "02", description: "Approved" },
      { low: "03", description: "Released" },
    ]);
  });

  it("returns structured error for invalid or unsupported XML", () => {
    const emptyRes = parseLocalDdicXml("");
    expect(emptyRes.ok).toBe(false);

    const unknownRes = parseLocalDdicXml("<root><FOO>1</FOO></root>");
    expect(unknownRes.ok).toBe(false);
  });
});
