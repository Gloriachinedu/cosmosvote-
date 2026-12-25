output "cloudfront_domain" {
  description = "CloudFront distribution domain name"
  value       = aws_cloudfront_distribution.frontend.domain_name
}

output "s3_bucket" {
  description = "S3 bucket name"
  value       = aws_s3_bucket.frontend.id
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID (needed for cache invalidation)"
  value       = aws_cloudfront_distribution.frontend.id
}

output "cdn_price_class" {
  description = "CloudFront price class in use (controls which edge locations are active)"
  value       = aws_cloudfront_distribution.frontend.price_class
}

output "immutable_assets_cache_policy_id" {
  description = "CloudFront cache policy ID used for /assets/* (1-year immutable)"
  value       = aws_cloudfront_cache_policy.immutable_assets.id
}

output "no_cache_html_policy_id" {
  description = "CloudFront cache policy ID used for HTML (no-cache)"
  value       = aws_cloudfront_cache_policy.no_cache_html.id
}

output "protected_branch" {
  description = "Branch name protected by Terraform-managed branch protection rules"
  value       = github_branch_protection.main.pattern
}

output "required_status_checks" {
  description = "Status checks required to pass before merging into the protected branch"
  value       = github_branch_protection.main.required_status_checks[*].context
}

output "canary_origin_group_id" {
  description = "CloudFront origin group ID used for canary traffic (weighted origin group)"
  value       = aws_cloudfront_origin_group.canary.id
}

output "canary_traffic_weight" {
  description = "Current percentage of traffic routed to the canary origin (0-100)"
  value       = var.canary_traffic_weight
}

output "stable_traffic_weight" {
  description = "Current percentage of traffic routed to the stable origin (0-100)"
  value       = 100 - var.canary_traffic_weight
}

output "canary_origin_id" {
  description = "Origin ID of the canary origin within the weighted origin group"
  value       = aws_cloudfront_origin_group.canary.member[0].origin_id
}

output "stable_origin_id" {
  description = "Origin ID of the stable origin within the weighted origin group"
  value       = aws_cloudfront_origin_group.canary.member[1].origin_id
}