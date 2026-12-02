import Foundation
#if targetEnvironment(simulator)
import UIKit

// The Visa Acceptance Devices SDK is device-only and cannot be linked into an
// iOS Simulator app.  Keep the JavaScript contract available for the
// screenshot target while making every Tap to Pay action explicitly unavailable.
@available(iOS 16.0, *)
@objc final class TapToPayManager: NSObject {
  enum SimulatorCurrency { case USD }

  private func unavailable() -> NSError {
    NSError(domain: "RTCTapToPay", code: 426, userInfo: [
      NSLocalizedDescriptionKey: "Tap to Pay on iPhone is unavailable in the iOS Simulator."
    ])
  }

  func activate(environmentName: String, activationCode: String, forceReactivation: Bool) async throws -> [String: Any] {
    throw unavailable()
  }

  func activationStatus(environmentName: String) async throws -> [String: Any] {
    ["activated": false, "environment": environmentName, "simulator": true]
  }

  func prepare(environmentName: String) async throws -> [String: Any] {
    throw unavailable()
  }

  func startSale(amount: Decimal, currency: SimulatorCurrency, environmentName: String, reference: String) async throws -> [String: Any] {
    throw unavailable()
  }

  @MainActor
  func showMerchantEducation(from viewController: UIViewController) async throws {
    throw unavailable()
  }

  @MainActor
  static func topViewController(from base: UIViewController? = nil) -> UIViewController? {
    base ?? UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)?
      .rootViewController
  }
}
#else
import MposUI
import OSLog
import ProximityReader
import UIKit

@available(iOS 16.0, *)
@objc final class TapToPayManager: NSObject {
  private var reader: MposUIReader?
  private var readerEnvironment: MposEnvironment?
  private var preparedOnlineService: MposUIOnline?
  private var activeOperation: String?
  private var diagnosticTrace: [String] = []
  private let diagnosticLogger = Logger(
    subsystem: Bundle.main.bundleIdentifier ?? "com.rounddacorner.vendor",
    category: "TapToPay"
  )

  private func safeDiagnosticText(_ value: String) -> String {
    let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
    let sensitiveMarkers = [
      "token", "secret", "authorization", "encrypted", "cryptogram",
      "cardnumber", "accountnumber", "primaryaccountnumber", " pan ",
    ]
    guard !sensitiveMarkers.contains(where: {
      normalized.lowercased().contains($0)
    }) else {
      return "[redacted]"
    }
    return String(normalized.prefix(512))
  }

  private func safeNSErrorDiagnostic(
    _ error: NSError,
    includeUnderlying: Bool = true
  ) -> [String: Any] {
    var diagnostic: [String: Any] = [
      "domain": error.domain,
      "code": error.code,
      "message": safeDiagnosticText(error.localizedDescription),
      "userInfoKeys": error.userInfo.keys.compactMap { $0 as? String }.sorted(),
    ]

    if let failureReason = error.localizedFailureReason {
      diagnostic["localizedFailureReason"] = safeDiagnosticText(failureReason)
    }

    if includeUnderlying,
       let underlying = error.userInfo[NSUnderlyingErrorKey] as? NSError {
      diagnostic["underlying"] = safeNSErrorDiagnostic(
        underlying,
        includeUnderlying: false
      )
    }

    return diagnostic
  }

  private func safeDeveloperInfo(from error: Error, nativeError: NSError) -> String? {
    if let value = nativeError.userInfo["developerInfo"] as? String {
      return safeDiagnosticText(value)
    }

    let reflected = String(describing: error)
    guard let range = reflected.range(of: "developerInfo:") else {
      return nil
    }
    return safeDiagnosticText(String(reflected[range.upperBound...]))
  }

  private func transactionFailure(_ error: Error) -> NSError {
    let nativeError = error as NSError
    var diagnostic = safeNSErrorDiagnostic(nativeError)
    let developerInfo = safeDeveloperInfo(from: error, nativeError: nativeError)
    if let developerInfo {
      diagnostic["developerInfo"] = developerInfo
    }
    diagnostic["trace"] = diagnosticTrace
    let developerInfoForLog = developerInfo ?? "unavailable"

    diagnosticLogger.error(
      "[TapToPayDiagnostic] stage=charge_result domain=\(nativeError.domain, privacy: .public) code=\(nativeError.code, privacy: .public) developer_info=\(developerInfoForLog, privacy: .public)"
    )

    let errorDescription = [
      nativeError.localizedDescription,
      developerInfo ?? "",
      String(describing: error),
    ].joined(separator: " ").lowercased()
    let setupNeedsRepair = errorDescription.contains("keychainloadingerror")
      || errorDescription.contains("keychain loading error")
    let userMessage = setupNeedsRepair
      ? "Tap to Pay setup on this iPhone needs repair. Reactivate the existing terminal before accepting another payment."
      : "Tap to Pay on iPhone transaction failed: \(nativeError.localizedDescription)"

    return NSError(domain: "RTCTapToPay", code: setupNeedsRepair ? 428 : 502, userInfo: [
      NSLocalizedDescriptionKey: userMessage,
      "tapToPayStage": "charge_result",
      "tapToPayErrorDomain": nativeError.domain,
      "tapToPayErrorCode": nativeError.code,
      "tapToPayErrorDiagnostic": diagnostic,
      "tapToPayRepairRequired": setupNeedsRepair,
    ])
  }

  private func environment(from value: String) -> MposEnvironment {
    value.lowercased() == "sandbox" || value.lowercased() == "test" ? .test : .live
  }

  private func requiredBuildSetting(_ key: String) throws -> String {
    let value = (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !value.isEmpty, !value.hasPrefix("$(") else {
      throw NSError(domain: "RTCTapToPay", code: 503, userInfo: [
        NSLocalizedDescriptionKey: "Tap to Pay on iPhone is missing the required native configuration: \(key)."
      ])
    }
    return value
  }

  private func optionalBuildSetting(_ key: String) -> String? {
    let value = (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard !value.isEmpty, !value.hasPrefix("$(") else { return nil }
    return value
  }

  private func enabledBuildSetting(_ key: String) -> Bool {
    guard let value = optionalBuildSetting(key)?.lowercased() else {
      return false
    }
    return ["1", "true", "yes"].contains(value)
  }

  private func identifierSuffix(_ value: String?) -> String {
    guard let value, !value.isEmpty else { return "not_configured" }
    return String(value.suffix(4))
  }

  private func logStage(_ stage: String, details: String = "") {
    let entry = details.isEmpty ? stage : "\(stage) \(details)"
    diagnosticTrace.append(String(entry.prefix(512)))
    if diagnosticTrace.count > 8 {
      diagnosticTrace.removeFirst(diagnosticTrace.count - 8)
    }
    diagnosticLogger.info(
      "[TapToPayDiagnostic] stage=\(stage, privacy: .public) \(details, privacy: .public)"
    )
  }

  private func configuredReader(environment: MposEnvironment) async throws -> MposUIReader {
    if let reader, readerEnvironment == environment { return reader }

    let merchantId = try requiredBuildSetting("CybersourceTapToPayMerchantId")
    let acceptanceDevicesSecret = try requiredBuildSetting(
      "CybersourceTapToPayAcceptanceDeviceSecret"
    )
    let credentials = try Credentials(
      merchantId: merchantId,
      secret: acceptanceDevicesSecret
    )

    let configuration = Configuration(
      resultConfiguration: .displayIndefinitely,
      summaryFeatures: [.sendReceiptViaEmail, .refundTransaction, .retryTransaction],
      signatureCapture: .onScreen,
      enrollmentConfiguration: .init(
        serialNumberInputMethod: .deviceList,
        confirmationScreenOption: .showWithSerialNumber
      )
    )
    diagnosticLogger.info(
      "[TapToPayDiagnostic] stage=reader_builder type=credentials environment=\(String(describing: environment), privacy: .public)"
    )
    let newReader = await mposUiBuilder(
      credentials: credentials,
      environment: environment,
      configuration: configuration
    )
    reader = newReader
    readerEnvironment = environment
    preparedOnlineService = nil
    return newReader
  }

  /// CyberSource 3.7.0 does not expose a separate prepare/warm-up method.
  /// Creating the configured reader and opening its online service performs
  /// the SDK initialization that would otherwise occur when checkout starts.
  @MainActor
  func prepare(environmentName: String) async throws -> [String: Any] {
    let requestedEnvironment = environment(from: environmentName)
    let reader = try await configuredReader(environment: requestedEnvironment)

    guard case .activated(let device) = await reader.activationStatus,
          device.environment == requestedEnvironment else {
      logStage(
        "reader_prepare_skipped",
        details: "reason=not_activated environment=\(String(describing: requestedEnvironment))"
      )
      return [
        "prepared": false,
        "activated": false,
        "environment": environmentName,
      ]
    }

    preparedOnlineService = try await reader.mposUIOnline()
    logStage(
      "reader_prepared",
      details: "environment=\(String(describing: requestedEnvironment)) device_id_suffix=\(identifierSuffix(device.deviceId))"
    )
    return [
      "prepared": true,
      "activated": true,
      "environment": environmentName,
    ]
  }

  private func ensureActivated(
    _ reader: MposUIReader,
    environment: MposEnvironment,
    activationCode: String? = nil,
    forceReactivationRequested: Bool = false
  ) async throws -> Bool {
    let configuredDeviceId = optionalBuildSetting("CybersourceTapToPayDeviceId")
    let forceReactivation = forceReactivationRequested
      || enabledBuildSetting("CybersourceTapToPayResetEnrollment")
    var existingDeviceId: String?

    // The SDK persists activation outside the JavaScript configuration.  A
    // prior live enrollment must not satisfy a requested sandbox enrollment.
    if case .activated(let device) = await reader.activationStatus,
       device.environment == environment {
      existingDeviceId = device.deviceId
      if !forceReactivation {
        logStage(
          "activation_reused",
          details: "environment=\(String(describing: environment)) device_id_suffix=\(identifierSuffix(device.deviceId)) configured_device_id_suffix=\(identifierSuffix(configuredDeviceId))"
        )
        return false
      }
    }

    let activation = await reader.activation()
    let reactivationDeviceId = configuredDeviceId ?? existingDeviceId
    logStage(
      forceReactivation ? "activation_reactivation_requested" : "activation_requested",
      details: "environment=\(String(describing: environment)) configured_device_id_suffix=\(identifierSuffix(configuredDeviceId)) reactivation_device_id_suffix=\(identifierSuffix(reactivationDeviceId))"
    )

    if let reactivationDeviceId {
      let result = await activation.activateWithOtp(
        environment: environment,
        otp: activationCode,
        deviceId: reactivationDeviceId
      )
      switch result {
      case .success(let device, let isNewDevice):
        logStage(
          "activation_succeeded",
          details: "new_device=\(isNewDevice) device_id_suffix=\(identifierSuffix(device.deviceId))"
        )
        return isNewDevice
      case .cancelledByUser:
        throw NSError(domain: "RTCTapToPay", code: 499, userInfo: [
          NSLocalizedDescriptionKey: "Device activation was cancelled."
        ])
      case .invalidOTP(let info):
        throw NSError(domain: "RTCTapToPay", code: 401, userInfo: [
          NSLocalizedDescriptionKey: "The activation code was not accepted: \(safeDiagnosticText(info))"
        ])
      case .error(let info):
        throw NSError(domain: "RTCTapToPay", code: 500, userInfo: [
          NSLocalizedDescriptionKey: "Device activation failed: \(safeDiagnosticText(info))"
        ])
      case .pendingOfflineTransactions:
        throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
          NSLocalizedDescriptionKey: "Device activation cannot continue while offline transactions are pending. Contact RTC support."
        ])
      @unknown default:
        throw NSError(domain: "RTCTapToPay", code: 500, userInfo: [
          NSLocalizedDescriptionKey: "Device activation returned an unknown result."
        ])
      }
    }

    let result = await activation.activateWithOtp(
      environment: environment,
      otp: activationCode
    )
    switch result {
    case .success(let device, let isNewDevice):
      logStage(
        "activation_succeeded",
        details: "new_device=\(isNewDevice) device_id_suffix=\(identifierSuffix(device.deviceId))"
      )
      return isNewDevice
    case .cancelledByUser:
      throw NSError(domain: "RTCTapToPay", code: 499, userInfo: [
        NSLocalizedDescriptionKey: "Device activation was cancelled."
      ])
    case .invalidOTP(let info):
      throw NSError(domain: "RTCTapToPay", code: 401, userInfo: [
        NSLocalizedDescriptionKey: "The activation code was not accepted: \(safeDiagnosticText(info))"
      ])
    case .error(let info):
      throw NSError(domain: "RTCTapToPay", code: 500, userInfo: [
        NSLocalizedDescriptionKey: "Device activation failed: \(info)"
      ])
    case .pendingOfflineTransactions:
      throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
        NSLocalizedDescriptionKey: "Device activation cannot continue while offline transactions are pending. Contact RTC support."
      ])
    @unknown default:
      throw NSError(domain: "RTCTapToPay", code: 500, userInfo: [
        NSLocalizedDescriptionKey: "Device activation returned an unknown result."
      ])
    }
  }

  @MainActor
  func activationStatus(environmentName: String) async throws -> [String: Any] {
    let requestedEnvironment = environment(from: environmentName)
    let reader = try await configuredReader(environment: requestedEnvironment)
    if case .activated(let device) = await reader.activationStatus,
       device.environment == requestedEnvironment {
      return [
        "activated": true,
        "deviceId": device.deviceId,
        "environment": environmentName,
      ]
    }
    return ["activated": false, "environment": environmentName]
  }

  @MainActor
  func activate(
    environmentName: String,
    activationCode: String,
    forceReactivation: Bool = false
  ) async throws -> [String: Any] {
    guard activeOperation == nil else {
      throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
        NSLocalizedDescriptionKey: "Another Tap to Pay operation is already in progress. Please wait and try again."
      ])
    }
    activeOperation = "activation"
    defer { activeOperation = nil }

    let requestedEnvironment = environment(from: environmentName)
    diagnosticTrace.removeAll(keepingCapacity: true)
    logStage(
      "setup_requested",
      details: "environment=\(String(describing: requestedEnvironment))"
    )
    let reader = try await configuredReader(environment: requestedEnvironment)
    let newlyActivated = try await ensureActivated(
      reader,
      environment: requestedEnvironment,
      activationCode: activationCode,
      forceReactivationRequested: forceReactivation
    )

    // Activation can replace the device credentials stored by the SDK.  Any
    // online service prepared before that point still carries the superseded
    // authentication context and will fail its JWT request even though the
    // device reactivation succeeded.  Force checkout to create a fresh online
    // service from the newly activated reader.
    preparedOnlineService = nil
    logStage("prepared_online_session_invalidated_after_activation")

    guard case .activated(let device) = await reader.activationStatus,
          device.environment == requestedEnvironment else {
      throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
        NSLocalizedDescriptionKey: "Tap to Pay on iPhone activation did not complete. Please try again."
      ])
    }

    if #available(iOS 18.0, *),
       newlyActivated,
       let viewController = Self.topViewController() {
      try await showMerchantEducation(from: viewController)
    }

    logStage(
      "setup_ready",
      details: "new_device=\(newlyActivated) device_id_suffix=\(identifierSuffix(device.deviceId))"
    )
    return [
      "activated": true,
      "newDevice": newlyActivated,
      "deviceId": device.deviceId,
    ]
  }

  @MainActor
  func startSale(amount: Decimal, currency: Currency, environmentName: String, reference: String) async throws -> [String: Any] {
    guard amount > 0 else {
      throw NSError(domain: "RTCTapToPay", code: 400, userInfo: [
        NSLocalizedDescriptionKey: "Transaction amount must be greater than zero."
      ])
    }
    guard activeOperation == nil else {
      throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
        NSLocalizedDescriptionKey: "Another Tap to Pay operation is already in progress. Please wait and try again."
      ])
    }
    activeOperation = "sale"
    defer { activeOperation = nil }

    let requestedEnvironment = environment(from: environmentName)
    diagnosticTrace.removeAll(keepingCapacity: true)
    logStage(
      "sale_requested",
      details: "environment=\(String(describing: requestedEnvironment)) amount=\(amount) currency=\(String(describing: currency)) reference_present=\(!reference.isEmpty)"
    )
    let reader = try await configuredReader(environment: requestedEnvironment)
    let newlyActivated = try await ensureActivated(
      reader,
      environment: requestedEnvironment
    )
    var activatedDeviceId: String?
    if case .activated(let device) = await reader.activationStatus,
       device.environment == requestedEnvironment {
      activatedDeviceId = device.deviceId
    }
    if #available(iOS 18.0, *),
       newlyActivated,
       let viewController = Self.topViewController() {
      try await showMerchantEducation(from: viewController)
    }
    let online: MposUIOnline
    if let preparedOnlineService {
      online = preparedOnlineService
      logStage("prepared_online_session_reused")
    } else {
      online = try await reader.mposUIOnline()
      preparedOnlineService = online
    }
    logStage("online_session_ready")
    let parameters = try ChargeParameters(amount: amount, currency: currency, customIdentifier: reference)
    logStage("charge_started")
    let result = await online.startChargeTransaction(with: parameters)

    switch result {
    case .success(let transaction):
      let processorRequestId = [
        transaction.processingDetails?.identifier,
        transaction.transactionDetails?.metadata?["requestID"],
        transaction.transactionDetails?.metadata?["requestId"],
      ]
        .compactMap { value -> String? in
          guard let value else { return nil }
          let normalized = value.trimmingCharacters(in: .whitespacesAndNewlines)
          return normalized.isEmpty ? nil : normalized
        }
        .first

      guard let processorRequestId else {
        logStage(
          "charge_succeeded_missing_processor_request_id",
          details: "partner_transaction_id_present=\(!transaction.identifier.isEmpty)"
        )
        throw NSError(domain: "RTCTapToPay", code: 502, userInfo: [
          NSLocalizedDescriptionKey:
            "Payment was approved, but CyberSource did not return its Request ID. Do not charge the customer again. Contact Round Da' Corner Support."
        ])
      }

      logStage(
        "charge_succeeded",
        details:
          "processor_request_id_present=true partner_transaction_id_present=\(!transaction.identifier.isEmpty)"
      )
      var response: [String: Any] = [
        "transactionId": processorRequestId,
        "partnerTransactionId": transaction.identifier,
        "provider": "CYBERSOURCE",
        "environment": environmentName,
        "reference": reference
      ]
      if let activatedDeviceId {
        response["deviceId"] = activatedDeviceId
      }
      return response
    case .payByLinkFallback:
      throw NSError(domain: "RTCTapToPay", code: 409, userInfo: [
        NSLocalizedDescriptionKey: "Tap to Pay on iPhone was unavailable. Please retry when the iPhone is online."
      ])
    case .failure(let error):
      throw transactionFailure(error)
    @unknown default:
      throw NSError(domain: "RTCTapToPay", code: 500, userInfo: [
        NSLocalizedDescriptionKey: "Tap to Pay on iPhone returned an unknown result."
      ])
    }
  }

  @available(iOS 18.0, *)
  @MainActor
  func showMerchantEducation(from viewController: UIViewController) async throws {
    let discovery = ProximityReaderDiscovery()
    let content = try await discovery.content(for: .payment(.howToTap))
    try await discovery.presentContent(content, from: viewController)
  }

  @MainActor
  static func topViewController(from base: UIViewController? = nil) -> UIViewController? {
    let root = base ?? UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)?
      .rootViewController
    if let navigation = root as? UINavigationController {
      return topViewController(from: navigation.visibleViewController)
    }
    if let tab = root as? UITabBarController {
      return topViewController(from: tab.selectedViewController)
    }
    if let presented = root?.presentedViewController {
      return topViewController(from: presented)
    }
    return root
  }
}
#endif
