package diagnostics

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

type (
	Credentials      struct{ User, Password string }
	PreMutationCause struct {
		SAPCode, Code, Phase string
		Status               int
		Responded            bool
	}
	ToolDiagnosticsOptions struct{ AllowDetail, IncludeNextAction bool }
	matchSpan              struct{ start, end int }
)

const (
	maxDiagnosticDetailChars = 500
	unknownSystemNextAction  = "Проверьте идентификатор системы (system) в настройках профиля SAP и убедитесь, что этот маршрут зарегистрирован на шлюзе sap-mcp."
)

func wordSet(words string) map[string]struct{} {
	f := strings.Fields(words)
	m := make(map[string]struct{}, len(f))
	for _, w := range f {
		m[w] = struct{}{}
	}
	return m
}
func inSet(m map[string]struct{}, s string) bool { _, ok := m[s]; return ok }
func strOf(m map[string]any, k string) string    { s, _ := m[k].(string); return s }
func parseDiagTable(raw string) map[string][2]string {
	m := map[string][2]string{}
	for _, row := range strings.Split(raw, "\x1e") {
		if p := strings.SplitN(row, "\x1f", 3); len(p) == 3 {
			m[p[0]] = [2]string{p[1], p[2]}
		}
	}
	return m
}

var (
	codeDiagnostics = parseDiagTable(
		"ACTIVATION_FAILED\x1fSAP не подтвердил активацию.\x1fПроверьте сообщения активации; при взаимных зависимостях публикуйте и активируйте объекты в одном батче через sap_propose_publish_batch.\x1eADAPTER_EXIT\x1fАдаптер SAP неожиданно завершился.\x1f\x1eCANCELLED\x1fЗапрос SAP отменён.\x1f\x1eHTTP_400\x1fSAP отклонил запрос (HTTP 400).\x1fПроверьте параметры запроса и ограничения SAP в поле detail; при работе с таблицами и DDIC сверьте схему через sap_table_definition.\x1eHTTP_401\x1f\x1fПроверьте учётные данные SAP-пользователя в профиле.\x1eHTTP_403\x1f\x1fПроверьте полномочия SAP-пользователя и флаг разрешения записи на сервере.\x1eHTTP_409\x1f\x1fПеречитайте состояние объекта (ETag, блокировки, CTS) перед повтором операции.\x1eHTTP_423\x1f\x1fОбъект заблокирован в редакторе SAP; закройте его в SAP GUI и повторите.\x1eINVALID_ARGUMENTS\x1fАдаптер SAP отклонил аргументы.\x1fСверьте имена и типы аргументов со схемой инструмента (sap_operations_catalog с includeSchemas=true).\x1e" +
			"INVALID_DDIC_DEFINITION\x1fНекорректное определение DDIC.\x1fПрочитайте эталонный объект того же типа через sap_read_ddic и проверьте структуру tables (DOMA: DD01V/DD07V, DTEL: DD04V, TTYP: DD40V/DD42V, TABL: DD02V/DD03P/DD09L, VIEW: DD25V/DD26V/DD27P, ENQU: DD25V/DD26E/DD27P, SHLP: DD30V/DD32P, MSAG: T100A/T100, ENHO: ENHO[TOOL=BADI_IMPL,SPOT_NAME]/ENH_BADI_IMPL_DATA[Z/Y IMPL_NAME,BADI_NAME,IMPL_CLASS,ACTIVE/IS_DEFAULT=X|\"\"]) или components для STRUCTURE.\x1eINVALID_ETAG\x1fАдаптер SAP отклонил ETag.\x1fПередайте точный ETag в двойных кавычках из sap_read_source/sap_read_ddic или \"new\" для явного создания нового объекта.\x1eINVALID_RESPONSE\x1fSAP вернул ответ в неизвестном формате.\x1f\x1eINVALID_TARGET\x1fАдаптер SAP отклонил объект.\x1f\x1eGATEWAY_404\x1fШлюз SAP вернул 404, не подтвердив отсутствие объекта.\x1f\x1eNO_INACTIVE_VERSION\x1fУ функционального модуля нет неактивного черновика.\x1f\x1eOBJECT_NOT_FOUND\x1fОбъект SAP не найден.\x1fПроверьте имя и тип объекта через sap_search; для создания нового объекта передайте expectedEtag=\"new\" и packageName.\x1eCOMPONENT_NOT_FOUND\x1fКомпонент класса не найден.\x1f\x1e" +
			"PACKAGE_NOT_FOUND\x1fПакет SAP не найден.\x1fПроверьте имя пакета через sap_search (type=DEVC) или создайте пакет шагом sap_create_package в батче.\x1eCTS_PRECHECK_FAILED\x1fCTS не подтвердил занятость include UXX.\x1fПроверьте держателей include L<FUGR>UXX в CTS и используйте соответствующий запрос.\x1eSAP_PRINCIPAL_MISMATCH\x1fUse the SAP account that submitted this transport request.\x1f\x1eSAP_PRINCIPAL_UNRECORDED\x1fThis transport plan has no recorded submitting account. Restore trusted submission evidence before retrying.\x1f\x1eSAP_RECOVERY_ARGUMENTS_MISMATCH\x1fJSON-файл не совпадает с сохранёнными аргументами операции SAP.\x1f\x1eOBJECT_LOCKED\x1fОбъект заблокирован редактором SAP.\x1fПопросите владельца блокировки закрыть объект в SAP GUI (SE80/SE24/SE37/SE11) и повторите проверку.\x1eREADBACK_MISMATCH\x1fSAP сохранил исходник, но обратное чтение отличается от отправленного текста.\x1fПеречитайте активный исходник в SAP через sap_read_source и сравните с локальным файлом по diff перед повторной публикацией.\x1e" +
			"RESPONSE_TOO_LARGE\x1fОтвет SAP превышает допустимый размер. Ограничьте поля или строки.\x1fСузьте выборку: укажите конкретные поля (fields), более строгий фильтр (where) или меньший maxRows.\x1eSTALE_SOURCE\x1fВерсия исходника в SAP изменилась.\x1fПеречитайте актуальный исходник/определение и ETag через sap_read_source (или sap_read_ddic) и повторите операцию с новым expectedEtag.\x1eSYNTAX_CHECK_FAILED\x1fИсходник не прошёл проверку синтаксиса SAP.\x1fИсправьте ошибки синтаксиса из syntax.errors и перепроверьте локальный файл через sap_check.\x1eTRANSPORT_CONFLICT\x1fОбъект уже связан с другим запросом CTS.\x1fПривяжите запрос, удерживающий объект (existingTransport), через sap_bind_transport или дождитесь его деблокирования.\x1eTRANSPORT_NOT_MODIFIABLE\x1fЗапрос CTS закрыт для изменений.\x1fСоздайте новый открытый запрос Workbench через sap_request_transport или sap_propose_publish_batch(createTransport) либо привяжите другой открытый запрос.\x1eWRITES_DISABLED\x1fВ адаптере SAP отключена запись.\x1fВключите запись в профиле SAP (SAP_WRITE_ENABLED=true) или используйте подтверждение операции в SAP Worktree.\x1e" +
			"ENV_POLICY_DENIED\x1fОперация запрещена политикой среды SAP.\x1fОперация заблокирована политикой среды; проверьте sap_task_context.policy и запросите разрешение у разработчика.\x1eENV_POLICY_CONFIRM_REQUIRED\x1fОперация требует явного подтверждения разработчика по политике среды SAP.\x1fОтправьте изменение на подтверждение разработчику через sap_operation_propose или sap_propose_publish_batch.\x1eOWN_TASK_REQUIRED\x1fВ выбранном запросе Workbench нет открытой задачи текущего SAP-пользователя.\x1fСоздайте задачу разработки (тип S) в этом же запросе через sap_create_transport_task или вручную в SAP GUI (SE09/SE10). Если объекты уже закреплены за запросом, не открывайте новый запрос — новый Workbench-запрос подходит только для свободных объектов.\x1eWORKBENCH_REQUEST_REQUIRED\x1fТребуется открытый запрос Workbench (TRFUNCTION=K, статус D).\x1fВыберите открытый (status=D) запрос Workbench (TRFUNCTION=K), а не задачу или настраивающий запрос.\x1eTRANSPORT_REQUIRED\x1fДля транспортируемого объекта необходимо указать запрос CTS.\x1fУкажите открытый запрос Workbench (transport) или передайте createTransport в sap_propose_publish_batch.\x1e" +
			"TRANSPORT_NOT_OWNED\x1fЗапрос или задача CTS принадлежат другому пользователю.\x1fИзменять описание может только владелец (AS4USER) запроса или задачи CTS.\x1eTRANSPORT_TASK_NOT_OWNED\x1fВыбранная задача CTS принадлежит другому пользователю.\x1fВыберите задачу, принадлежащую текущему SAP-пользователю, или создайте собственную задачу через sap_create_transport_task или вручную в SE09/SE10 внутри того же запроса (для свободных объектов можно выбрать другой открытый запрос Workbench).\x1eOPERATION_UNSUPPORTED\x1fОперация пока не поддерживается подключённым шлюзом SAP IDE REST.\x1fОбновите шлюз sap-mcp до версии с поддержкой этого маршрута REST API. Для создания задачи разработки откройте транзакцию SE09/SE10 и создайте подзадачу типа S внутри того же запроса Workbench (если объекты уже закреплены за ним, новый запрос не подходит; новый Workbench-запрос допустим только для свободных объектов).\x1eTRANSPORT_READBACK_MISMATCH\x1fОперация выполнена, но привязка объекта к ожидаемому запросу CTS не подтверждена.\x1fПроверьте состав запроса через sap_get_transport и при необходимости зарегистрируйте объект через sap_record_object.\x1e" +
			"PACKAGE_REQUIRED\x1fДля создания объекта необходимо указать пакет разработки (packageName).\x1fУкажите целевой пакет разработки (packageName) или $TMP для локального объекта.\x1eBRIDGE_UNAVAILABLE\x1fВ SAP отсутствует необходимый модуль моста ZMCP_BRIDGE.\x1fПроверьте установленные модули моста через sap_bridge_status и при необходимости установите недостающие модули.\x1eOBJECT_EXISTS\x1fОбъект SAP уже существует.\x1fОбъект уже существует в SAP: прочитайте его актуальный ETag через sap_read_source/sap_read_ddic и выполните обновление вместо создания.\x1eINVALID_DDIC_KIND\x1fНесовместимый вид DDIC-объекта (прозрачная таблица TABL vs структура STRUCTURE).\x1fИспользуйте type=STRUCTURE для структур (INTTAB) и type=TABL только для прозрачных таблиц (TRANSP).\x1eINVALID_SOURCE\x1fНекорректный исходный текст ABAP.\x1f\x1eDDIC_CATALOG_MISMATCH\x1fАктивное определение DDIC и каталог TADIR/CTS не совпадают.\x1fПеречитайте DDIC-объект через sap_read_ddic и проверьте пакет объекта в TADIR.\x1eSTRUCTURE_NOT_WRITABLE\x1fСтруктура содержит неактивную версию и не может быть изменена.\x1fАктивируйте неактивную версию структуры в SAP перед изменением.\x1e" +
			"POST_WRITE_CHECK_FAILED\x1f\x1fПроверьте ошибки синтаксиса после записи и при необходимости опубликуйте зависимые объекты в одном батче через sap_propose_publish_batch.\x1ePOST_ACTIVATION_CHECK_FAILED\x1f\x1fПроверьте ошибки активации/синтаксиса и активируйте зависимые объекты в одном батче через sap_propose_publish_batch.\x1eTHREAD_REQUIRED\x1f\x1fОткройте тред с привязанным SAP-профилем и повторите действие.\x1ePROFILE_NOT_FOUND\x1f\x1fВыберите и привяжите доступный SAP-профиль к текущему треду, затем повторите действие.\x1ePROFILE_ROUTE_CHANGED\x1f\x1fМаршрут профиля изменился. Проверьте настройки профиля SAP и заново привяжите его к треду.\x1eSAP_PR_SCOPE_MISSING\x1f\x1fПривяжите тред-владелец PR к нужному SAP-профилю и повторите действие.\x1eSAP_PR_SCOPE_MISMATCH\x1f\x1fВерните привязку треда-владельца на исходный SAP-профиль и маршрут этого PR перед выполнением операции.")
	KnownCodes = func() map[string]struct{} {
		codes := wordSet(`ERROR INTERNAL_ERROR NETWORK_ERROR TIMEOUT ACTIVATION_UNSUPPORTED BRIDGE_UNAVAILABLE BUFFER_CHECK_UNSUPPORTED CLASS_NOT_TRANSPORTABLE CREATION_UNSUPPORTED DDIC_CATALOG_MISMATCH DRAFT_NOT_SYNTAX_VERIFIED INCOMPLETE_CTS_HEADERS INVALID_DDIC_DEFINITION INVALID_DDIC_KIND INVALID_PATH INVALID_SOURCE LANDSCAPE_WRITE_FORBIDDEN NO_CODE OBJECT_EXISTS OBJECT_NOT_FOUND OWN_TASK_REQUIRED PACKAGE_EXISTS PACKAGE_NOT_CONFIRMED PACKAGE_NOT_FOUND COMPONENT_NOT_FOUND CTS_PRECHECK_FAILED PACKAGE_REQUIRED PARTIAL_OPERATION POST_ACTIVATION_CHECK_FAILED POST_WRITE_CHECK_FAILED READBACK_MISMATCH STRUCTURE_NOT_WRITABLE TRANSPORT_NOT_CONFIRMED TRANSPORT_NOT_OWNED TRANSPORT_READBACK_MISMATCH TRANSPORT_REQUIRED TRANSPORT_TASK_NOT_OWNED OPERATION_UNSUPPORTED UNEXPECTED_ACTIVE_CHANGE UNKNOWN_CTS_STATUS WORKBENCH_REQUEST_REQUIRED WRITE_NOT_CONFIRMED SUBMISSION_INTERRUPTED UNVERIFIED_RESULT STATE_WRITE_FAILED SAP_PR_SCOPE_MISSING SAP_PR_SCOPE_MISMATCH`)
		for code, entry := range codeDiagnostics {
			if entry[0] != "" {
				codes[code] = struct{}{}
			}
		}
		return codes
	}()
	DiagnosticPhases       = wordSet(`write readback repository_check transport_readback create_transport create_transport_task record_object activate active_readback write_response ddic_readback create_package package_readback block_readback revert inactive_readback maintenance_dialog maintenance_dialog_readback create_component component_readback write_class_texts class_text_readback move_method_visibility visibility_readback write_class_part part_readback create_function_group function_group_readback create_function_module function_module_readback delete_editor_buffer editor_buffer_readback patch_structure structure_readback move_object_package install_bridge bridge_readback delete_class_component component_absence_readback source_readback delete_ddic ddic_absence_readback delete_object object_absence_readback tadir_absence_readback`)
	PreMutationWritePhases = wordSet(`write create_transport create_transport_task record_object activate create_package revert create_component write_class_texts move_method_visibility write_class_part create_function_group create_function_module delete_editor_buffer patch_structure move_object_package install_bridge delete_class_component delete_ddic delete_object`)
	httpErrorCodePattern   = regexp.MustCompile(`^HTTP_[45][0-9]{2}$`)
	transportIDPattern     = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)
	ownerPattern           = regexp.MustCompile(`(?i)^[A-Z0-9_.@-]{1,40}$`)
	syntaxCodePattern      = regexp.MustCompile(`^[A-Z][A-Z0-9]{0,7}[-:][0-9]{1,4}$`)
	backendCodePattern     = regexp.MustCompile(`(?i)^[A-Z0-9_.:-]{1,64}$`)
	controlCharPattern     = regexp.MustCompile(`[\x00-\x1F\x7F]+`)
	whitespaceRunPattern   = regexp.MustCompile(`\s+`)
	transportFields        = wordSet(`trkorr strkorr transport request task number existingTransport requestedTransport parent`)
	ownerFields            = wordSet(`owner lockOwner user`)
	validationDetailCodes  = wordSet(`HTTP_400 INVALID_DDIC_DEFINITION OWN_TASK_REQUIRED INVALID_ARGUMENTS INVALID_TARGET INVALID_DDIC_KIND INVALID_SOURCE INVALID_ETAG READBACK_MISMATCH TRANSPORT_READBACK_MISMATCH WORKBENCH_REQUEST_REQUIRED TRANSPORT_REQUIRED TRANSPORT_TASK_NOT_OWNED PACKAGE_REQUIRED BRIDGE_UNAVAILABLE BUFFER_CHECK_UNSUPPORTED CLASS_NOT_TRANSPORTABLE CREATION_UNSUPPORTED DDIC_CATALOG_MISMATCH STRUCTURE_NOT_WRITABLE OBJECT_EXISTS OPERATION_UNSUPPORTED PACKAGE_EXISTS SYNTAX_CHECK_FAILED`)
	fatalPreMutationCodes  = wordSet(`OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED BUFFER_CHECK_UNSUPPORTED LANDSCAPE_WRITE_FORBIDDEN CLASS_NOT_TRANSPORTABLE INVALID_ARGUMENTS INVALID_TARGET INVALID_SOURCE INVALID_DDIC_DEFINITION INVALID_DDIC_KIND INVALID_PATH INVALID_ETAG`)
	canonicalDiagKeys      = strings.Fields(`lockOwner owner existingTransport syntax adapterExit backendCode diff nextAction`)
)

func IsValidationDetailCode(code string) bool { return inSet(validationDetailCodes, code) }
func IsFatalPreMutationCode(code string) bool {
	return inSet(fatalPreMutationCodes, strings.ToUpper(strings.TrimSpace(code)))
}
func NextAction(code string) string { return codeDiagnostics[code][1] }
func ErrorMessage(code string) string {
	return cmp.Or(codeDiagnostics[code][0], fmt.Sprintf("Запрос к SAP завершился ошибкой (%s).", code))
}
func isWordRune(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) || r == '_' }

func ErrorCode(v string) (string, bool) {
	if v != "" && (inSet(KnownCodes, v) || httpErrorCodePattern.MatchString(v)) {
		return v, true
	}
	return "", false
}
func IsUnknownSystemError(details map[string]any, message string) bool {
	return strings.Contains(strings.ToLower(message), "unknown_system") ||
		slices.ContainsFunc([]string{"backendCode", "code", "detail", "error", "title", "message"}, func(k string) bool {
			return strings.Contains(strings.ToLower(strOf(details, k)), "unknown_system")
		})
}
func ContextualNextAction(code string, details map[string]any, message string) string {
	if IsUnknownSystemError(details, message) {
		return unknownSystemNextAction
	}
	return NextAction(code)
}
func IsPreMutationBadRequest(cause PreMutationCause) bool {
	code, ok := ErrorCode(cause.SAPCode)
	if !ok {
		code, _ = ErrorCode(cause.Code)
	}
	return (code == "HTTP_400" || cause.Status == 400) && !cause.Responded && (cause.Phase == "" || inSet(PreMutationWritePhases, cause.Phase))
}
func ContainsCredential(value string, creds Credentials, includeUser bool) bool {
	if value == "" {
		return false
	}
	if (includeUser && creds.User != "" && strings.EqualFold(value, creds.User)) ||
		(creds.Password != "" && (value == creds.Password || (utf8.RuneCountInString(creds.Password) >= 8 && strings.Contains(value, creds.Password)))) {
		return true
	}
	if creds.User == "" || creds.Password == "" {
		return false
	}
	raw := []byte(creds.User + ":" + creds.Password)
	return strings.Contains(value, base64.RawStdEncoding.EncodeToString(raw)) || strings.Contains(value, base64.RawURLEncoding.EncodeToString(raw))
}
func SafeTransportIdentifier(value string, creds Credentials) (string, bool) {
	if transportIDPattern.MatchString(value) && !ContainsCredential(value, creds, true) {
		return value, true
	}
	return "", false
}
func buildAlternativesRegexp(items []string) *regexp.Regexp {
	var unique []string
	for _, item := range items {
		if item == "" {
			continue
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		unique = append(unique, item)
		if enc.Encode(item) == nil && buf.Len() >= 3 {
			s := strings.TrimSuffix(buf.String(), "\n")
			unique = append(unique, s[1:len(s)-1])
		}
	}
	if len(unique) == 0 {
		return nil
	}
	slices.SortFunc(unique, func(a, b string) int { return cmp.Or(cmp.Compare(len(b), len(a)), cmp.Compare(a, b)) })
	unique = slices.Compact(unique)
	for i, s := range unique {
		unique[i] = regexp.QuoteMeta(s)
	}
	return regexp.MustCompile(strings.Join(unique, "|"))
}
func compileCredentialMatchers(creds Credentials) (*regexp.Regexp, *regexp.Regexp) {
	var secrets, names []string
	if creds.Password != "" {
		secrets = append(secrets, creds.Password)
	}
	if creds.User != "" && creds.Password != "" {
		raw := []byte(creds.User + ":" + creds.Password)
		secrets = append(secrets, base64.StdEncoding.EncodeToString(raw), base64.RawStdEncoding.EncodeToString(raw), base64.RawURLEncoding.EncodeToString(raw), base64.URLEncoding.EncodeToString(raw))
	}
	if creds.User != "" {
		names = []string{creds.User, strings.ToUpper(creds.User), strings.ToLower(creds.User)}
	}
	return buildAlternativesRegexp(secrets), buildAlternativesRegexp(names)
}
func findStandaloneSpans(text string, namesRe *regexp.Regexp, stopAfterFirst bool) []matchSpan {
	var spans []matchSpan
	for off := 0; off < len(text); {
		loc := namesRe.FindStringIndex(text[off:])
		if loc == nil {
			break
		}
		s, e := off+loc[0], off+loc[1]
		lR, _ := utf8.DecodeLastRuneInString(text[:s])
		rR, _ := utf8.DecodeRuneInString(text[e:])
		if (s == 0 || !isWordRune(lR)) && (e == len(text) || !isWordRune(rR)) {
			if spans, off = append(spans, matchSpan{s, e}), e; stopAfterFirst {
				return spans
			}
		} else {
			_, sz := utf8.DecodeRuneInString(text[s:])
			off = s + max(1, sz)
		}
	}
	return spans
}
func CredentialTextGuard(creds Credentials) func(string) bool {
	secretsRe, namesRe := compileCredentialMatchers(creds)
	return func(text string) bool {
		return text != "" && ((secretsRe != nil && secretsRe.MatchString(text)) || (namesRe != nil && len(findStandaloneSpans(text, namesRe, true)) > 0))
	}
}
func CredentialRedactor(creds Credentials) func(string) string {
	secretsRe, namesRe := compileCredentialMatchers(creds)
	if secretsRe == nil && namesRe == nil {
		return func(text string) string { return text }
	}
	return func(text string) string {
		if text == "" {
			return text
		}
		var spans []matchSpan
		if secretsRe != nil {
			for _, loc := range secretsRe.FindAllStringIndex(text, -1) {
				spans = append(spans, matchSpan{loc[0], loc[1]})
			}
		}
		if namesRe != nil {
			spans = append(spans, findStandaloneSpans(text, namesRe, false)...)
		}
		if len(spans) == 0 {
			return text
		}
		slices.SortFunc(spans, func(a, b matchSpan) int { return cmp.Or(cmp.Compare(a.start, b.start), cmp.Compare(b.end, a.end)) })
		var b strings.Builder
		b.Grow(len(text))
		last := 0
		for _, sp := range spans {
			if sp.start >= last {
				b.WriteString(text[last:sp.start] + "[redacted]")
				last = sp.end
			}
		}
		b.WriteString(text[last:])
		return b.String()
	}
}
func RedactTransportIdentifiers(value any, creds Credentials, key string) any {
	switch v := value.(type) {
	case string:
		if (inSet(transportFields, key) && ContainsCredential(v, creds, true)) || (inSet(ownerFields, key) && ContainsCredential(v, creds, false)) {
			return nil
		}
	case []any:
		childKey := ""
		if key == "tasks" || key == "matchingRequests" {
			childKey = "task"
		}
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = RedactTransportIdentifiers(item, creds, childKey)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for field, item := range v {
			out[field] = RedactTransportIdentifiers(item, creds, field)
		}
		return out
	}
	return value
}
func asInt(v any) (int, bool) {
	switch n := v.(type) {
	case int:
		return n, true
	case int64:
		return int(n), true
	case float64:
		return int(n), n == float64(int(n))
	case json.Number:
		i, err := n.Int64()
		return int(i), err == nil
	}
	return 0, false
}
func firstInt(m map[string]any, keys ...string) (int, bool) {
	for _, k := range keys {
		if n, ok := asInt(m[k]); ok {
			return n, true
		}
	}
	return 0, false
}
func firstStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s := strOf(m, k); s != "" {
			return s
		}
	}
	return ""
}
func toAnySlice(raw any) []any {
	switch s := raw.(type) {
	case []any:
		return s
	case []map[string]any:
		out := make([]any, len(s))
		for i, m := range s {
			out[i] = m
		}
		return out
	case []string:
		out := make([]any, len(s))
		for i, v := range s {
			out[i] = v
		}
		return out
	}
	return nil
}
func extractRawSyntaxList(m map[string]any) []any {
	for _, k := range [3]string{"errors", "messages", "findings"} {
		if items := toAnySlice(m[k]); len(items) > 0 {
			return items
		}
	}
	return nil
}
func extractSyntaxEntries(items []any, creds Credentials) []map[string]any {
	out := make([]map[string]any, 0, min(len(items), 10))
	for _, raw := range items[:min(len(items), 10)] {
		fields := map[string]any{}
		switch item := raw.(type) {
		case map[string]any:
			for _, k := range [6]string{"line", "column", "col", "row", "position", "offset"} {
				if val, ok := asInt(item[k]); ok && val >= 0 && val <= 10_000_000 {
					fields[k] = val
				}
			}
			if code := strOf(item, "code"); code != "" {
				if _, isKnown := ErrorCode(code); (isKnown || syntaxCodePattern.MatchString(code)) && !ContainsCredential(code, creds, true) {
					fields["code"] = code
				}
			}
			if msg := sanitizeDiagnosticText(firstStr(item, "message", "text", "msg", "detail"), creds); msg != "" {
				fields["message"] = msg
			}
			for _, k := range [5]string{"include", "object", "program", "word", "severity"} {
				if san := sanitizeDiagnosticText(strOf(item, k), creds); san != "" {
					fields[k] = san
				}
			}
		case string:
			if san := sanitizeDiagnosticText(item, creds); san != "" {
				fields["message"] = san
			}
		}
		out = append(out, fields)
	}
	return out
}
func FormatSyntaxErrors(syntax map[string]any, creds Credentials, maxItems int) string {
	rawItems := extractRawSyntaxList(syntax)
	if len(rawItems) == 0 {
		return ""
	}
	program, limit := sanitizeDiagnosticText(strOf(syntax, "program"), creds), min(len(rawItems), cmp.Or(maxItems, 5))
	parts := make([]string, 0, limit)
	for _, entry := range extractSyntaxEntries(rawItems[:limit], creds) {
		if len(entry) == 0 {
			continue
		}
		obj := cmp.Or(firstStr(entry, "include", "object", "program"), program)
		loc := obj
		if line, hasLine := firstInt(entry, "line", "row"); hasLine {
			lc := fmt.Sprintf("line %d", line)
			if col, hasCol := firstInt(entry, "column", "col", "offset"); hasCol {
				lc = fmt.Sprintf("line %d, col %d", line, col)
			}
			if loc = lc; obj != "" {
				loc = obj + " (" + lc + ")"
			}
		}
		if msg := firstStr(entry, "message", "code"); loc != "" && msg != "" {
			parts = append(parts, loc+": "+msg)
		} else if s := cmp.Or(msg, loc); s != "" {
			parts = append(parts, s)
		}
	}
	if len(parts) == 0 {
		return ""
	}
	if len(rawItems) > limit {
		return fmt.Sprintf("%s (+%d more)", strings.Join(parts, "; "), len(rawItems)-limit)
	}
	return strings.Join(parts, "; ")
}
func sanitizeDiagnosticText(value string, creds Credentials) string {
	if value == "" {
		return ""
	}
	cleaned := strings.TrimSpace(whitespaceRunPattern.ReplaceAllString(controlCharPattern.ReplaceAllString(CredentialRedactor(creds)(value), " "), " "))
	if runes := []rune(cleaned); len(runes) > maxDiagnosticDetailChars {
		return string(runes[:maxDiagnosticDetailChars-1]) + "…"
	}
	return cleaned
}
func ToolDiagnostics(data map[string]any, creds Credentials, opts ToolDiagnosticsOptions) map[string]any {
	result := map[string]any{}
	if data == nil {
		return result
	}
	for _, key := range [3]string{"lockOwner", "owner", "existingTransport"} {
		pat := ownerPattern
		if key == "existingTransport" {
			pat = transportIDPattern
		}
		if val := strOf(data, key); val != "" && pat.MatchString(val) && !ContainsCredential(val, creds, true) {
			result[key] = val
		}
	}
	var syntaxErrors []any
	if syn, ok := data["syntax"].(map[string]any); ok {
		syntaxErrors = extractRawSyntaxList(syn)
	} else if chk, ok := data["check"].(map[string]any); ok {
		syntaxErrors = extractRawSyntaxList(chk)
	} else {
		syntaxErrors = toAnySlice(data["syntaxErrors"])
	}
	if nonEmpty := slices.DeleteFunc(extractSyntaxEntries(syntaxErrors, creds), func(e map[string]any) bool { return len(e) == 0 }); len(nonEmpty) > 0 {
		result["syntax"] = map[string]any{"errors": nonEmpty}
	}
	if ae, ok := data["adapterExit"].(map[string]any); ok {
		if code, ok := asInt(ae["code"]); ok && code >= 0 && code <= 255 {
			result["adapterExit"] = map[string]any{"code": code}
		}
	}
	codeStr, statusVal := strOf(data, "code"), 0
	statusVal, _ = asInt(data["status"])
	if opts.AllowDetail || IsValidationDetailCode(codeStr) || statusVal == 400 {
		rawDetail := strOf(data, "detail")
		if strings.TrimSpace(rawDetail) == "" && IsValidationDetailCode(codeStr) && codeStr != "HTTP_400" {
			rawDetail = strOf(data, "message")
		}
		if d := sanitizeDiagnosticText(rawDetail, creds); d != "" {
			result["detail"] = d
		}
		if d := sanitizeDiagnosticText(strOf(data, "diff"), creds); d != "" {
			result["diff"] = d
		}
		if bc := strOf(data, "backendCode"); bc != "" && backendCodePattern.MatchString(bc) && !ContainsCredential(bc, creds, true) {
			result["backendCode"] = bc
		}
	}
	if opts.IncludeNextAction {
		rawNext := strOf(data, "nextAction")
		if strings.TrimSpace(rawNext) == "" {
			rawNext = ContextualNextAction(codeStr, data, strOf(data, "message"))
		}
		if next := sanitizeDiagnosticText(rawNext, creds); next != "" {
			result["nextAction"] = next
		}
	}
	return result
}
func FormatToolDiagnostics(message string, details map[string]any) string {
	if len(details) == 0 {
		return message
	}
	detailText, seen := strings.TrimSpace(strOf(details, "detail")), map[string]struct{}{"detail": {}}
	var orderedKeys, extra []string
	for _, k := range canonicalDiagKeys {
		if _, ok := details[k]; ok {
			orderedKeys, seen[k] = append(orderedKeys, k), struct{}{}
		}
	}
	for k := range details {
		if !inSet(seen, k) {
			extra = append(extra, k)
		}
	}
	slices.Sort(extra)
	restParts := make([]string, 0, len(orderedKeys)+len(extra))
	for _, k := range append(orderedKeys, extra...) {
		if s, ok := details[k].(string); ok {
			restParts = append(restParts, k+"="+s)
		} else if b, err := json.Marshal(details[k]); err == nil {
			restParts = append(restParts, k+"="+string(b))
		} else {
			restParts = append(restParts, fmt.Sprintf("%s=%v", k, details[k]))
		}
	}
	return strings.Join(slices.DeleteFunc([]string{message, detailText, strings.Join(restParts, " · ")}, func(s string) bool { return s == "" }), " ")
}
