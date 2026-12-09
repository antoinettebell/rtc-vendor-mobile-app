import assert from "node:assert/strict";
import { getWalkUpPosAccess, getVendorPaymentCapabilities } from "./vendorPaymentCapabilities.helper.js";

const basic = { capabilities: { employeeWalkUpPos: false, walkUpPosPaymentMethods: [] } };
const basicTap = { capabilities: { walkUpPos: true, employeeWalkUpPos: false, tapToPay: true, walkUpPosPaymentMethods: ['CASH', 'TAP_TO_PAY'] } };
assert.deepEqual(getWalkUpPosAccess({ foodTruck: { plan: basicTap } }), { allowed: true, walkUpPos: true, cash: true, tapToPay: true });
const growth = { capabilities: { employeeWalkUpPos: true, walkUpPosPaymentMethods: ["CASH"] } };
assert.deepEqual(getWalkUpPosAccess({ foodTruck: { plan: basic } }).allowed, false);
assert.equal(getWalkUpPosAccess({ foodTruck: { plan: growth } }).allowed, true);
assert.equal(getVendorPaymentCapabilities({}, { plan: growth }).cash, true);
assert.equal(getWalkUpPosAccess({ userType: "EMPLOYEE", employeeCapabilities: { employeeWalkUpPos: false } }).allowed, false);
assert.equal(getWalkUpPosAccess({ userType: "EMPLOYEE", employeeCapabilities: { employeeWalkUpPos: true, walkUpPosPaymentMethods: ["CASH"] } }).allowed, true);
assert.equal(getWalkUpPosAccess({ foodTruck: { plan: growth } }).allowed, true);
assert.equal(getWalkUpPosAccess({ foodTruck: { plan: basic } }).allowed, false);
console.log("vendor walk-up capability tests passed");
