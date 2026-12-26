import type {
  AddStaffInput,
  CustomerChange,
  CustomerDetail,
  CustomerList,
  MemberChange,
  StaffAction,
  StaffJobs,
  StaffMember,
} from "@palouse/schemas";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { call } from "../src/api.ts";

const get = <T>(key: string[], path: string) => queryOptions({ queryKey: key, queryFn: () => call<T>("GET", path) });
export const queries = {
  customers: (q: string) =>
    // The list stays on screen while the next letter is looked up.
    queryOptions({
      ...get<CustomerList>(["customers", "list", q], `/v1/customers?q=${encodeURIComponent(q)}`),
      placeholderData: keepPreviousData,
    }),
  customer: (id: string) => get<CustomerDetail>(["customers", id], `/v1/customers/${encodeURIComponent(id)}`),
  actions: get<StaffAction[]>(["actions"], "/v1/actions"),
  jobs: get<StaffJobs>(["jobs"], "/v1/jobs"),
  staff: get<StaffMember[]>(["staff"], "/v1/staff"),
};
export const api = {
  changeCustomer: (id: string, input: CustomerChange) => call("POST", `/v1/customers/${id}/changes`, input),
  changeMember: (id: string, memberId: string, input: MemberChange) =>
    call("POST", `/v1/customers/${id}/members/${memberId}/changes`, input),
  addStaff: (input: AddStaffInput) => call<{ sent: boolean }>("POST", "/v1/staff", input),
  removeStaff: (id: string) => call("DELETE", `/v1/staff/${encodeURIComponent(id)}`),
};
